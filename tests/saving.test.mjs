import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionSource } from "./helpers.mjs";

// The saving module through its own interface, with a folder in memory, a clock the test moves and local storage in a
// Map. The browser check `scripts/smoke-saving.mjs` runs the same paths in the real editor.
const { alone, withDiskLock, createSaving, createLeftCopies, tabLocks, writeHandle, fingerprint, AUTOSAVE_MS } = await import("../public/saving.js");
const { createScriptKeys } = await import("../public/script-keys.js");
const { isHelperHandle, helperKeyOf } = await import("../public/studio-helper.js");

function folder() {
  let tick = 1000;
  const disk = new Map();
  const gates = new Map(); // name -> promise a write waits for
  const log = [];
  return {
    disk, log,
    hold(name) { let open; gates.set(name, new Promise((r) => { open = r; })); return () => { gates.delete(name); open(); }; },
    outside(name, text) { disk.set(name, { text, lastModified: ++tick }); },
    port: {
      // A handle with a `path` is a file in a folder: two files may share a name (TOOLS-361).
      async write(handle, text) {
        if (handle.fail) throw new Error("The disk is full.");
        log.push([handle.name, text]);
        await gates.get(handle.path ?? handle.name);
        if (handle.fail) throw new Error("The disk is full.");
        disk.set(handle.path ?? handle.name, { text, lastModified: ++tick });
        return tick;
      },
      async file(handle) { const f = disk.get(handle.path ?? handle.name); return { lastModified: f.lastModified, text: async () => f.text }; },
      async permitted(handle, ask) { (handle.asked ??= []).push(ask); return handle.allow !== false; },
      pickSave: null,
      download(text, name) { log.push(["download", name, text]); },
    },
  };
}
const clock = () => {
  const c = { t: 50_000, timers: new Map(), seq: 0 };
  c.port = { now: () => c.t, later: (fn, ms) => { const id = ++c.seq; c.timers.set(id, { fn, at: c.t + ms }); return id; }, cancel: (id) => c.timers.delete(id) };
  c.run = (ms) => { c.t += ms; for (const [id, x] of [...c.timers]) if (x.at <= c.t) { c.timers.delete(id); x.fn(); } };
  return c;
};
const settle = () => new Promise((r) => setTimeout(r, 0));
const notFound = () => Object.assign(new Error("gone"), { name: "NotFoundError" });
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await settle(); assert.ok(ok(), "settled"); };

// A stand-in editor: the open script's record and its text, as app.js keeps them.
function setup({ text = "# A\n\nOne.\n", handle = { name: "a.md" } } = {}) {
  const files = folder(), time = clock(), store = new Map(), events = [];
  if (handle) files.outside(handle.name, text);
  const script = { handle: null, name: "", savedText: "", fileModified: 0, saving: false, autoSaving: false, saveError: "", needsPermission: false, conflict: false, inBrowser: false, blank: "" };
  const ed = { doc: { id: 1 }, text, ready: true, paused: false };
  const ports = {
    script,
    editor: { ready: () => ed.ready, doc: () => ed.doc, text: () => ed.text, dirty: () => ed.text !== script.savedText, paused: () => ed.paused },
    files: files.port,
    browser: { name: async () => "from-title.md", create: async (name, t) => { files.outside(name, t); return { handle: { name }, modified: files.disk.get(name).lastModified }; } },
    drafts: { get: (k) => (store.has(k) ? structuredClone(store.get(k)) : null), set: (k, v) => { store.set(k, structuredClone(v)); return true; }, del: (k) => store.delete(k) },
    clock: time.port,
    on: {
      status: () => events.push("status"),
      conflict: (at) => events.push(["conflict", at]),
      written: async (h) => events.push(["written", h.name]),
      done: (moved) => events.push(["done", !!moved]),
      renamed: async (from, to, { place, ...o }) => { events.push(["renamed", from, to, o]); return place(); },
      placed: (h, o) => events.push(["placed", h.name, o]),
      left: (w) => events.push(["left", w.handle.name, w.text]),
    },
  };
  const saving = createSaving(ports);
  // Opening a script, as loadText does: the record starts from the file.
  const open = (h, t) => {
    ed.doc = { id: Math.random() };
    ed.text = t;
    saving.open({ handle: h, name: h?.name ?? "demo.md", savedText: t, modified: h ? files.disk.get(h.name).lastModified : 0 });
  };
  if (handle) open(handle, text);
  return { files, time, store, events, script, ed, saving, open, ports };
}

test("saving: the interface is small, and app.js reaches saving only through it", () => {
  const { saving } = setup();
  assert.deepEqual(Object.keys(saving).sort(), ["allow", "drafts", "flush", "idle", "open", "queued", "save", "saveAs", "saveCopy", "saveLeft", "saveMine", "schedule", "stop"]);
  assert.deepEqual(Object.keys(saving.drafts).sort(), ["all", "del", "discard", "discarded", "drop", "failed", "get", "keep", "movable", "move", "offer", "ready", "restore", "saved", "set", "step", "stored", "take", "wrote"]);
  assert.equal(AUTOSAVE_MS, 1500);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /save-queue\.js/, "the save queue is the module's own");
  assert.doesNotMatch(app, /\.createWritable\(|function (save|saveAs|saveInBrowser|writeLeft|diskConflict|keepDraft|finishSave)\(/, "no saving code is left in app.js");
  assert.doesNotMatch(app, /`draft:\$\{/, "drafts are kept by the module");
});

test("saving: auto-save waits 1.5 s on the clock it is given, then writes to the open file", async () => {
  const { files, time, script, ed, saving, events } = setup();
  ed.text = "# A\n\nOne. Two.\n";
  saving.schedule();
  time.run(AUTOSAVE_MS - 1);
  await settle();
  assert.equal(files.log.length, 0);
  time.run(1);
  await until(() => !script.saving);
  assert.deepEqual(files.log, [["a.md", "# A\n\nOne. Two.\n"]]);
  assert.equal(script.savedText, ed.text);
  assert.equal(script.fileModified, files.disk.get("a.md").lastModified);
  assert.deepEqual(files.disk.get("a.md").text, ed.text);
  assert.ok(events.some((e) => e[0] === "written" && e[1] === "a.md"));
  // An auto-save never shows the browser's permission prompt.
  assert.deepEqual(script.handle.asked, [false]);
  assert.deepEqual(saving.queued(), []);
});

test("saving: nothing is scheduled while a \"/\" command is typed, for a clean script, or after a conflict", () => {
  const { time, script, ed, saving } = setup();
  saving.schedule();
  assert.equal(time.timers.size, 0, "clean");
  ed.text += "x";
  ed.paused = true;
  saving.schedule();
  assert.equal(time.timers.size, 0, "paused");
  ed.paused = false;
  script.conflict = true;
  saving.schedule();
  assert.equal(time.timers.size, 0, "conflict");
  script.conflict = false;
  saving.schedule();
  assert.equal(time.timers.size, 1);
  saving.stop();
  assert.equal(time.timers.size, 0, "stop clears it");
});

test("saving: opening another script stops a waiting auto-save and starts the record from the new file", async () => {
  const s = setup();
  s.files.outside("b.md", "# B\n");
  s.ed.text = "# A\n\nOne. Waiting.\n";
  s.saving.schedule();
  Object.assign(s.script, { conflict: true, saveError: "x", needsPermission: true });
  s.open({ name: "b.md" }, "# B\n");
  s.time.run(AUTOSAVE_MS);
  await settle();
  assert.equal(s.time.timers.size, 0);
  assert.equal(s.files.log.length, 0);
  assert.deepEqual([s.script.name, s.script.conflict, s.script.saveError, s.script.needsPermission, s.script.savedText], ["b.md", false, "", false, "# B\n"]);
});

test("saving: a click that waits for an auto-save of the same script runs after it, with its own flags", async () => {
  const s = setup();
  const A = s.script.handle, release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Auto.\n";
  s.saving.save({ auto: true });
  await settle();
  s.ed.text = "# A\n\nOne. Auto. Click.\n";
  s.saving.save();
  release();
  await until(() => !s.script.saving && s.files.log.length === 2);
  assert.deepEqual(s.files.log.map(([, t]) => t), ["# A\n\nOne. Auto.\n", "# A\n\nOne. Auto. Click.\n"]);
  assert.deepEqual(A.asked, [false, true], "the click may show the browser's prompt");
  assert.equal(s.script.savedText, "# A\n\nOne. Auto. Click.\n");
});

test("saving: a save always goes to the script it was made for, also when another script opens while it runs", async () => {
  const s = setup();
  const A = s.script.handle, B = { name: "b.md" };
  s.files.outside("b.md", "# B\n\nBee.\n");
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Alpha one.\n";
  s.saving.save(); // Ctrl+S: A's write starts and waits
  await settle();
  s.ed.text = "# A\n\nOne. Alpha one. Alpha two.\n";
  s.saving.save({ auto: true }); // waits for its turn
  s.saving.flush(); // leaving A, as loadText does
  s.open(B, "# B\n\nBee.\n");
  s.ed.text = "# B\n\nBee. Bravo.\n";
  s.saving.save(); // Ctrl+S on B while A's write runs
  assert.deepEqual(s.saving.queued().map((h) => h.name).sort(), ["a.md", "b.md"]);
  release();
  await until(() => !s.script.saving && s.files.disk.get("b.md").text.includes("Bravo"));
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Alpha one. Alpha two.\n");
  assert.equal(s.files.disk.get("b.md").text, "# B\n\nBee. Bravo.\n");
  assert.ok(s.files.log.every(([name, text]) => (name === "a.md" ? !text.includes("Bee") : !text.includes("Alpha"))), JSON.stringify(s.files.log));
  // B's record follows only B's own write.
  assert.equal(s.script.handle, B);
  assert.equal(s.script.savedText, "# B\n\nBee. Bravo.\n");
  assert.equal(s.script.fileModified, s.files.disk.get("b.md").lastModified);
  // A's left request was written with auto-save rules: no permission prompt.
  assert.ok(A.asked.slice(1).every((ask) => ask === false), JSON.stringify(A.asked));
});

test("saving: a script the person left that cannot be written keeps its text as a draft stamped by the clock", async () => {
  const s = setup();
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. First.\n";
  s.saving.save();
  await settle();
  s.store.set("draft:a.md", { text: null, at: 1, asks: [{ id: "k" }], broll: { s1: true } });
  s.ed.text = "# A\n\nOne. Lost?\n";
  s.saving.save({ auto: true });
  s.script.handle.fail = true; // the next write of a.md fails
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  s.time.t = 77_000;
  release();
  await until(() => !s.script.saving);
  assert.deepEqual(s.store.get("draft:a.md"), { text: "# A\n\nOne. Lost?\n", at: 77_000, asks: [{ id: "k" }], broll: { s1: true } });
  assert.equal(s.script.saveError, "", "A's problem does not show on B");
});

// TOOLS-361: drafts go by each script's own key (keyOf), so two files called script.md never share one.
function keyedSetup() {
  const A = { name: "script.md", path: "a/script.md" }, B = { name: "script.md", path: "b/script.md" };
  const s = setup({ handle: null });
  s.files.outside("a/script.md", "# A\n\nOne.\n");
  s.files.outside("b/script.md", "# B\n\nTwo.\n");
  const ids = new Map([[A, "file:a"], [B, "file:b"]]);
  s.ports.keys = { of: (handle, name) => ids.get(handle) ?? name, adopt: (handle) => { ids.set(handle, `file:${handle.path}`); return ids.get(handle); } };
  s.saving = createSaving(s.ports);
  const open = (h, t) => { s.ed.doc = { id: Math.random() }; s.ed.text = t; s.saving.open({ handle: h, name: h.name, savedText: t, modified: s.files.disk.get(h.path).lastModified }); };
  return { s, A, B, open };
}
test("saving: Save as to another file of the same name gives it this script's keys under its own key; the old key's draft goes", async () => {
  const { s, A, open } = keyedSetup();
  open(A, "# A\n\nOne.\n");
  s.store.set("draft:file:a", { text: null, at: 1, asks: [{ id: "k" }] });
  s.files.port.pickSave = async () => ({ name: "script.md", path: "c/script.md" });
  await s.saving.saveAs();
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed"), [["renamed", "file:a", "file:c/script.md", { clear: false }]]);
  assert.equal(s.store.has("draft:file:a"), false);
  assert.equal(s.files.disk.get("c/script.md").text, "# A\n\nOne.\n");
});
test("saving: Save as onto a file that has its key already keeps that key; the draft kept for what the file held before goes", async () => {
  const { s, A, open } = keyedSetup();
  s.ports.keys.adopt = () => "file:b"; // the same file, the same key, whatever the handle (script-keys.js adopt)
  s.saving = createSaving(s.ports);
  open(A, "# A\n\nOne.\n");
  s.store.set("draft:file:b", { text: "# B\n\nOld words.\n", at: 1, asks: [{ id: "old" }] });
  s.files.port.pickSave = async () => ({ name: "script.md", path: "b/script.md" }); // the picker's own handle for b
  await s.saving.saveAs();
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed"), [["renamed", "file:a", "file:b", { clear: false }]]);
  assert.equal(s.store.has("draft:file:b"), false, "no asks or words of the script the file held before come back");
  assert.equal(s.files.disk.get("b/script.md").text, "# A\n\nOne.\n");
  // Another script opened while the file was written: the file's old draft goes all the same; the open script's stays.
  const t = keyedSetup();
  t.s.ports.keys.adopt = () => "file:b";
  t.s.saving = createSaving(t.s.ports);
  t.open(t.A, "# A\n\nOne.\n");
  t.s.store.set("draft:file:b", { text: null, at: 1, asks: [{ id: "old" }] });
  t.s.store.set("draft:file:a", { text: null, at: 1, asks: [{ id: "mine" }] });
  const release = t.s.files.hold("b/script.md");
  t.s.files.port.pickSave = async () => ({ name: "script.md", path: "b/script.md" });
  const run = t.s.saving.saveAs();
  await settle();
  t.open(t.A, "# A\n\nOne.\n"); // opened again meanwhile
  release();
  await run;
  assert.equal(t.s.store.has("draft:file:b"), false);
  assert.deepEqual(t.s.store.get("draft:file:a"), { text: null, at: 1, asks: [{ id: "mine" }] });
});
test("saving: Save as of a browser script takes a crashed tab's draft along to the file; an open tab's stays (TOOLS-654)", async () => {
  const s = setup({ text: "# A\n\nOne.\n", handle: { name: "a.md" } });
  s.script.inBrowser = true;
  s.files.port.pickSave = async () => ({ name: "script.md", path: "b/script.md" });
  s.ports.drafts.keys = (prefix) => [...s.store.keys()].filter((k) => k.startsWith(prefix));
  s.ports.tab = "me";
  s.ports.gone = async (tab) => tab === "crashed";
  s.ports.keys = { of: (h, name) => (h?.path ? "file:b" : name), adopt: async () => "file:b" };
  s.ports.on.renamed = async (from, to, { clear, place }) => { place(); s.saving.drafts.move(from, to, { clear }); return true; }; // as app.js does
  s.saving = createSaving(s.ports);
  const words = (text) => ({ text, at: 1, asks: [] });
  s.store.set("tabDraft:crashed:a.md", words("crashed"));
  s.store.set("tabDraft:open:a.md", words("open"));
  s.store.set("tabDraft:crashed:file:b", words("what the file held before"));
  await s.saving.saveAs();
  await until(() => s.store.has("tabDraft:crashed:file:b") && !s.store.has("tabDraft:crashed:a.md"));
  assert.deepEqual([...s.store].map(([k, v]) => [k, v.text]).sort(), [["tabDraft:crashed:file:b", "crashed"], ["tabDraft:open:a.md", "open"]]);
});

// Second look on the release (PR #89, P1): the draft kept for what the picked file held before goes, but not when the
// picked file is the script's own: its draft was kept as the person left it while the key was still on its way.
// `adopt` waits here until the test lets it answer.
function pausedAdopt(s, key) {
  let answer, asked = false;
  const kept = new Promise((r) => { answer = () => r(key); });
  s.ports.keys.adopt = () => { asked = true; return kept; };
  s.saving = createSaving(s.ports);
  return { answer, asked: () => asked };
}
test("saving: Save as onto the script's own file, left before its key is kept: the draft kept for it as it was left stays", async () => {
  const { s, A, B, open } = keyedSetup();
  const adopt = pausedAdopt(s, "file:a");
  open(A, "# A\n\nOne.\n");
  s.files.port.pickSave = async () => ({ name: "script.md", path: "a/script.md" }); // the picker's own handle for a
  const run = s.saving.saveAs();
  await until(adopt.asked); // the file is written; its key is on its way
  // The person opens another script: the app keeps the one they leave, with its asks, marks and "Check" flags.
  const left = { text: null, at: 1, asks: [{ id: "mine" }], broll: { B1: "check" } };
  s.store.set("draft:file:a", left);
  s.store.set("draft:file:b", { text: null, at: 1, asks: [{ id: "theirs" }] });
  open(B, "# B\n\nTwo.\n");
  adopt.answer();
  await run;
  assert.deepEqual(s.store.get("draft:file:a"), left, "the script that was left keeps its draft");
  assert.deepEqual(s.store.get("draft:file:b"), { text: null, at: 1, asks: [{ id: "theirs" }] }, "and so does the script open now");
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed"), [], "no keys move");
  assert.equal(s.script.handle, B, "the script open now keeps its file");
  assert.equal(s.files.disk.get("a/script.md").text, "# A\n\nOne.\n");
});
test("saving: Save as onto another file, left before its key is kept: only the draft kept for what that file held before goes", async () => {
  const { s, A, B, open } = keyedSetup();
  const adopt = pausedAdopt(s, "file:c");
  s.files.outside("c/script.md", "# C\n\nOld.\n");
  open(A, "# A\n\nOne.\n");
  s.store.set("draft:file:c", { text: "# C\n\nOld words.\n", at: 1, asks: [{ id: "old" }] });
  s.files.port.pickSave = async () => ({ name: "script.md", path: "c/script.md" });
  const run = s.saving.saveAs();
  await until(adopt.asked);
  s.store.set("draft:file:a", { text: null, at: 1, asks: [{ id: "mine" }] }); // kept as the person leaves it
  s.store.set("draft:file:b", { text: null, at: 1, asks: [{ id: "theirs" }] });
  open(B, "# B\n\nTwo.\n");
  adopt.answer();
  await run;
  assert.equal(s.store.has("draft:file:c"), false, "no asks or words of what the picked file held before come back");
  assert.deepEqual(s.store.get("draft:file:a"), { text: null, at: 1, asks: [{ id: "mine" }] });
  assert.deepEqual(s.store.get("draft:file:b"), { text: null, at: 1, asks: [{ id: "theirs" }] });
  assert.equal(s.script.handle, B);
  assert.equal(s.script.name, "script.md");
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed"), []);
});
test("saving: Save as of a browser script, left before the file's key is kept: its own draft and its browser copy stay (R7-17)", async () => {
  const { s, B, open } = keyedSetup();
  const adopt = pausedAdopt(s, "file:c");
  s.files.outside("script.md", "# Mine\n\nIn the browser.\n");
  s.saving.open({ handle: { name: "script.md" }, name: "script.md", browser: true, savedText: "# Mine\n\nIn the browser.\n", modified: 1 });
  s.ed.text = "# Mine\n\nIn the browser.\n";
  s.store.set("draft:file:c", { text: "# C\n\nOld words.\n", at: 1, asks: [{ id: "old" }] });
  s.files.port.pickSave = async () => ({ name: "script.md", path: "c/script.md" });
  const run = s.saving.saveAs();
  await until(adopt.asked);
  s.store.set("draft:script.md", { text: null, at: 1, asks: [{ id: "mine" }] }); // kept under its name as the person leaves it
  open(B, "# B\n\nTwo.\n");
  adopt.answer();
  await run;
  assert.deepEqual(s.store.get("draft:script.md"), { text: null, at: 1, asks: [{ id: "mine" }] }, "the browser script's own draft stays");
  assert.equal(s.store.has("draft:file:c"), false, "the draft kept for what the picked file held before goes");
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed"), []);
  assert.deepEqual(s.events.filter((e) => e[0] === "placed"), [["placed", "script.md", {}]], "no `was`: the browser copy stays");
  assert.equal(s.script.handle, B);
});
test("saving: a left script's failed saves keep its draft under its own key, running or queued; another file of that name keeps its own", async () => {
  const { s, A, B, open } = keyedSetup();
  open(A, "# A\n\nOne.\n");
  const release = s.files.hold("a/script.md");
  s.ed.text = "# A\n\nOne. First.\n";
  s.saving.save(); // runs and waits
  await settle();
  s.ed.text = "# A\n\nOne. Second.\n";
  s.saving.flush(); // leaving A: waits behind the running save
  open(B, "# B\n\nTwo.\n");
  s.store.set("draft:file:b", { text: null, at: 1, asks: [], broll: { B9: true } }); // B's own draft
  A.fail = true; // both writes of A fail
  s.time.t = 66_000;
  release();
  await until(() => !s.script.saving);
  assert.equal(s.store.get("draft:file:a").text, "# A\n\nOne. Second.\n");
  assert.equal(s.store.get("draft:file:a").at, 66_000);
  assert.deepEqual(s.store.get("draft:file:b"), { text: null, at: 1, asks: [], broll: { B9: true } });
  assert.equal(s.store.has("draft:script.md"), false, "nothing under the shared name");
});
test("saving: saveLeft that meets a file changed elsewhere keeps the words in the draft under that file's own key", async () => {
  const { s, A, B, open } = keyedSetup();
  open(B, "# B\n\nTwo.\n");
  s.store.set("draft:file:a", { text: null, at: 1, asks: [{ id: "k" }], broll: { B3: true } }); // A's asks and flags
  s.files.outside("a/script.md", "# A\n\nChanged elsewhere.\n");
  s.time.t = 70_000;
  const written = await s.saving.saveLeft({ handle: A, name: "script.md", text: "# A\n\nOne, shorter.\n", browser: false, savedText: "# A\n\nOne.\n" });
  assert.equal(written, null);
  assert.deepEqual(s.store.get("draft:file:a"), { text: "# A\n\nOne, shorter.\n", at: 70_000, asks: [{ id: "k" }], broll: { B3: true } });
  assert.equal(s.store.has("draft:script.md"), false);
});

// TOOLS-358: the agent's answer lands in a script the person left; it goes to that script's own file.
test("saving: saveLeft writes a left script's new words to its own file with the auto-save rules, and says so", async () => {
  const s = setup();
  const A = s.script.handle;
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  const written = await s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne, shorter.\n", browser: false, savedText: "# A\n\nOne.\n" });
  assert.equal(written.text, "# A\n\nOne, shorter.\n");
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne, shorter.\n");
  assert.ok(A.asked.every((ask) => ask === false), "no permission prompt");
  assert.deepEqual(s.events.filter((e) => e[0] === "left"), [["left", "a.md", "# A\n\nOne, shorter.\n"]]);
  assert.equal(s.script.handle.name, "b.md", "the open script's record is not touched");
  assert.equal(s.script.savedText, "# B\n");
});

test("saving: saveLeft while a save runs waits its turn, after the older write of that file, and compares with what it left", async () => {
  const s = setup();
  const A = s.script.handle;
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Typed.\n";
  s.saving.flush(); // leaving A with words not saved yet, as loadText does: the write starts and waits
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  let written = null;
  const p = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne. Typed. Answered.\n", browser: false, savedText: "# A\n\nOne.\n" }).then((w) => { written = w; });
  await settle();
  assert.equal(written, null, "it waits for the running save");
  release();
  await p;
  assert.equal(written.text, "# A\n\nOne. Typed. Answered.\n");
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Typed. Answered.\n");
  assert.equal(s.store.has("draft:a.md"), false, "no false changed-on-disk draft");
  assert.deepEqual(s.events.filter((e) => e[0] === "left").map((e) => e[2]), ["# A\n\nOne. Typed.\n", "# A\n\nOne. Typed. Answered.\n"], "the app hears each write of the left file");
});

test("saving: saveLeft during a Save as or a save into the browser still reaches its own file", async () => {
  const s = setup();
  const A = s.script.handle;
  s.open(null, "# Demo\n\nWords.\n"); // the demo: no file yet
  s.ports.files.pickSave = async () => ({ name: "picked.md" });
  const release = s.files.hold("picked.md");
  const saved = s.saving.saveAs();
  await until(() => s.script.saving);
  let written = null;
  const p = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne, answered.\n", browser: false, savedText: "# A\n\nOne.\n" }).then((w) => { written = w; });
  release();
  await saved;
  await p;
  assert.equal(written?.text, "# A\n\nOne, answered.\n");
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne, answered.\n");
  assert.equal(s.files.disk.get("picked.md").text, "# Demo\n\nWords.\n");
  assert.equal(s.script.saving, false);
  // The same while the demo goes into the browser (Ctrl+S where no file can be picked).
  const t = setup();
  const B = t.script.handle;
  t.open(null, "# Demo\n\nMore.\n");
  let made;
  const gate = new Promise((r) => { made = r; });
  const create = t.ports.browser.create;
  t.ports.browser.create = async (name, text) => { await gate; return create(name, text); };
  const inBrowser = t.saving.save();
  await until(() => t.script.saving);
  const q = t.saving.saveLeft({ handle: B, name: "a.md", text: "# A\n\nTwo, answered.\n", browser: false, savedText: "# A\n\nOne.\n" });
  made();
  await inBrowser;
  assert.equal((await q)?.text, "# A\n\nTwo, answered.\n");
  assert.equal(t.files.disk.get("a.md").text, "# A\n\nTwo, answered.\n");
  assert.equal(t.script.saving, false);
});

test("saving: a script left while its auto-save runs, then answered by the agent, ends with the answer in its file", async () => {
  const s = setup();
  const A = s.script.handle;
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Typed.\n";
  s.saving.save({ auto: true }); // A's auto-save runs and waits
  await settle();
  s.ed.text = "# A\n\nOne. Typed more.\n";
  s.saving.flush(); // leaving A: its newer words wait for the running save
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  const p = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne. Typed more. Answered.\n", browser: false, savedText: "# A\n\nOne.\n" });
  release();
  const written = await p;
  await until(() => !s.script.saving);
  assert.equal(written?.text, "# A\n\nOne. Typed more. Answered.\n");
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Typed more. Answered.\n");
});

test("saving: saveLeft says it is done only once its own words are written, also when an older write of that file is on its way", async () => {
  const s = setup();
  const A = s.script.handle;
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Typed.\n";
  s.saving.save({ auto: true }); // A's own save runs and waits
  await settle();
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  const p2 = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nTwo.\n", browser: false, savedText: "# A\n\nOne.\n" });
  release();
  const release2 = s.files.hold("a.md"); // the queued write of "Two." waits too
  await until(() => s.files.log.some(([n, t]) => n === "a.md" && t === "# A\n\nTwo.\n"));
  let third = null;
  const p3 = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nThree.\n", browser: false, savedText: "# A\n\nOne.\n" }).then((w) => { third = w; });
  release2();
  assert.equal((await p2)?.text, "# A\n\nTwo.\n");
  await p3;
  assert.equal(third?.text, "# A\n\nThree.\n", "the newer words' promise ends with their own write");
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nThree.\n");
});

test("saving: idle() ends once every save asked for so far is written, the left ones too", async () => {
  const s = setup();
  const A = s.script.handle;
  await s.saving.idle(); // nothing runs: at once
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nOne. Typed.\n";
  s.saving.flush();
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne. Typed. Answered.\n", browser: false, savedText: "# A\n\nOne.\n" });
  let done = false;
  const p = s.saving.idle().then(() => { done = true; });
  await settle();
  assert.equal(done, false, "a save still runs");
  release();
  await p;
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Typed. Answered.\n");
  // A saveLeft write that runs on its own (no save running) is waited for too.
  const hold = s.files.hold("a.md");
  const direct = s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nAgain.\n", browser: false, savedText: "# A\n\nOne. Typed. Answered.\n" });
  let quiet = false;
  const q = s.saving.idle().then(() => { quiet = true; });
  await settle();
  assert.equal(quiet, false, "the direct write still runs");
  hold();
  await direct;
  await q;
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nAgain.\n");
});

test("saving: idle() waits through a save that was waiting behind the running one", async () => {
  const s = setup();
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nFirst.\n";
  s.saving.save(); // runs and waits
  await settle();
  s.ed.text = "# A\n\nSecond.\n";
  s.saving.save(); // waits behind it
  let quiet = false;
  const p = s.saving.idle().then(() => { quiet = true; });
  const release2 = (release(), s.files.hold("a.md"));
  await until(() => s.files.log.some(([n, t]) => n === "a.md" && t === "# A\n\nSecond.\n"));
  assert.equal(quiet, false, "the second save still runs");
  release2();
  await p;
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nSecond.\n");
});

test("saving: saveLeft never writes over a file changed on disk: its words wait as a draft", async () => {
  const s = setup();
  const A = s.script.handle;
  s.files.outside("b.md", "# B\n");
  s.open({ name: "b.md" }, "# B\n");
  s.files.outside("a.md", "# A\n\nChanged elsewhere.\n");
  s.time.t = 88_000;
  const written = await s.saving.saveLeft({ handle: A, name: "a.md", text: "# A\n\nOne, shorter.\n", browser: false, savedText: "# A\n\nOne.\n" });
  assert.equal(written, null);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nChanged elsewhere.\n");
  assert.equal(s.store.get("draft:a.md").text, "# A\n\nOne, shorter.\n");
  assert.equal(s.store.get("draft:a.md").at, 88_000);
});

test("saving: a file changed on disk is not written over; Save mine writes this version", async () => {
  const s = setup();
  s.files.outside("a.md", "# A\n\nElsewhere.\n");
  s.ed.text = "# A\n\nOne. Mine.\n";
  await s.saving.save({ auto: true });
  const at = s.files.disk.get("a.md").lastModified;
  assert.deepEqual(s.events.filter((e) => e[0] === "conflict"), [["conflict", at]]);
  assert.equal(s.script.conflict, true);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nElsewhere.\n");
  s.saving.schedule();
  assert.equal(s.time.timers.size, 0, "auto-save waits for the person's choice");
  await s.saving.saveMine();
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Mine.\n");
  assert.equal(s.script.conflict, false);
  // The same text on disk with a newer time is no conflict.
  s.files.outside("a.md", "# A\n\nOne. Mine.\n");
  s.ed.text = "# A\n\nOne. Mine. More.\n";
  await s.saving.save({ auto: true });
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nOne. Mine. More.\n");
});

test("saving: without write access auto-save asks for Allow saving; a click shows the reason; allow() saves", async () => {
  const s = setup();
  const A = s.script.handle;
  A.allow = false;
  s.ed.text = "# A\n\nNeeds access.\n";
  await s.saving.save({ auto: true });
  assert.equal(s.script.needsPermission, true);
  assert.deepEqual(A.asked, [false]);
  assert.equal(s.files.log.length, 0);
  await s.saving.save();
  assert.equal(s.script.saveError, "No permission to write this file.");
  assert.deepEqual(A.asked, [false, true]);
  A.allow = true;
  await s.saving.allow();
  await until(() => !s.script.saving && s.files.log.length === 1);
  assert.equal(s.script.needsPermission, false);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nNeeds access.\n");
});

test("a deferred New script waits for an edit and then saves into the browser", async () => {
  for (const action of ["timer", "flush"]) {
    const s = setup({ handle: null, text: "# Untitled script\n" });
    s.open(null, s.ed.text);
    s.script.blank = s.ed.text;
    s.saving.schedule();
    s.saving.flush();
    await s.saving.idle();
    assert.equal(s.time.timers.size, 0);
    assert.equal(s.files.disk.size, 0);
    s.ed.text += "First words.\n";
    s.saving.schedule();
    if (action === "timer") s.time.run(AUTOSAVE_MS);
    else s.saving.flush();
    assert.equal(s.script.autoSaving, true, "the first auto-save stays quiet too");
    await s.saving.idle();
    assert.equal(s.script.autoSaving, false);
    assert.equal(s.files.disk.get("from-title.md")?.text, s.ed.text);
    assert.equal(s.script.blank, "");
    assert.equal(s.script.inBrowser, true);
  }
});

for (const stage of ["create", "move", "error"]) {
  test("Undo during a deferred first save keeps the same script during " + stage, async () => {
    const s = setup({ handle: null, text: "# Untitled script\n" });
    s.open(null, s.ed.text);
    s.script.blank = s.ed.text;
    s.script.blankKey = "new:abcdefghijklmnopqrst:untitled-script.md";
    const create = s.ports.browser.create, rename = s.ports.on.renamed;
    let resume, attempts = 0;
    const pause = () => new Promise(resolve => { resume = resolve; });
    s.ports.browser.create = async (...args) => {
      attempts++;
      if (stage !== "move") await pause();
      if (stage === "error") throw Object.assign(Error("Full"), { created: true });
      return create(...args);
    };
    s.ports.on.renamed = async (...args) => {
      if (stage === "move") await pause();
      return rename(...args);
    };
    s.ed.text += "First edit. Second edit.\n";
    s.saving.flush();
    await until(() => resume);
    // Undo replaces the document object, as restore does, without opening another script.
    s.ed.doc = { id: 2 };
    s.ed.text = "# Untitled script\nFirst edit.\n";
    resume();
    await s.saving.idle();
    if (stage === "error") {
      assert.equal(s.script.saveError, "Full");
      assert.equal(s.script.handle, null);
    } else {
      assert.equal(s.script.handle?.name, "from-title.md");
      assert.equal(s.script.blankKey, "");
    }
    s.saving.flush();
    await s.saving.idle();
    assert.equal(attempts, 1);
    if (stage !== "error") assert.equal(s.files.disk.get("from-title.md").text, s.ed.text);
  });
}

test("a full browser stops the first auto-save without looping or losing the edit", async () => {
  const s = setup({ handle: null });
  s.open(null, s.ed.text);
  s.script.blank = s.ed.text;
  s.ed.text += "Keep this edit.\n";
  s.ports.browser.create = async () => { throw Error("Full"); };
  s.saving.flush();
  await s.saving.idle();
  assert.equal(s.script.saveError, "Full");
  assert.equal(s.time.timers.size, 0);
  assert.notEqual(s.script.savedText, s.ed.text);
  assert.equal(s.script.handle, null);
});

test("a failed first save holds exactly the newly written copy and reports the error", async () => {
  const s = setup({ handle: null }), name = "from-title.md", held = [];
  const { dir } = await tabs(s.files.disk);
  const copies = createLeftCopies({
    store: new Map(), dir: async () => dir,
    hold: async (chosen, verify) => {
      held.push(await (await verify()).getFile());
      return holdIn(dir)(chosen, verify);
    },
  });
  const handle = { name, isSameEntry: async h => h.name === name };
  s.ports.browser.create = async (n, text) => { s.files.outside(n, text); return { handle, modified: 1 }; };
  let discarded;
  s.ports.browser.discard = (...args) => { discarded = args; return copies.discard(...args); };
  s.ports.on.renamed = async () => { throw Error("Could not move list"); };
  s.ed.text += "Keep these words.\n";
  await s.saving.save();
  assert.deepEqual(discarded, [name, s.ed.text, handle]);
  assert.equal(await held[0].text(), s.ed.text);
  assert.equal(s.files.disk.size, 0);
  assert.equal(s.script.saveError, "Could not move list");
  assert.equal(s.script.handle, null);
});

test("saving: a script without a file goes into the browser under its title's name; one opened meanwhile is left alone", async () => {
  const s = setup({ handle: null });
  s.open(null, "# From title\n");
  s.ed.text = "# From title\n\nTyped.\n";
  await s.saving.save({ auto: true });
  assert.equal(s.files.disk.size, 0, "auto-save never asks where to save");
  await s.saving.save();
  assert.equal(s.files.disk.get("from-title.md").text, "# From title\n\nTyped.\n");
  assert.equal(s.script.name, "from-title.md");
  assert.equal(s.script.inBrowser, true);
  assert.equal(s.script.savedText, s.ed.text);
  assert.deepEqual(s.events.filter((e) => e[0] === "renamed" || e[0] === "placed"), [["renamed", "demo.md", "from-title.md", { clear: false }], ["placed", "from-title.md", { browser: true }]]);
  // Another script opens while the browser copy is made: its record and its B-roll keys are not touched.
  const t = setup({ handle: null });
  t.open(null, "# From title\n");
  t.ed.text = "# From title\n\nTyped.\n";
  const run = t.saving.save();
  t.open(null, "# Other\n");
  await run;
  assert.equal(t.script.name, "demo.md");
  assert.equal(t.script.handle, null);
  assert.ok(!t.events.some((e) => e[0] === "renamed"), "no B-roll link or draft moves to the other script");
});

test("saving: Save as moves a browser script to a file: renamed with its keys cleared, then placed", async () => {
  const s = setup({ handle: null });
  s.files.outside("move-me.md", "# Move me\n");
  s.saving.open({ handle: { name: "move-me.md" }, name: "move-me.md", browser: true, savedText: "# Move me\n", modified: 1 });
  s.ed.text = "# Move me\n\nLine.\n";
  s.store.set("draft:move-me.md", { text: "x", at: 1, asks: [] });
  s.files.port.pickSave = async (suggested) => { s.events.push(["picked", suggested]); return { name: "moved.md" }; };
  await s.saving.saveAs();
  assert.equal(s.files.disk.get("moved.md").text, "# Move me\n\nLine.\n");
  assert.deepEqual(s.events.filter((e) => ["picked", "renamed", "placed"].includes(e[0])), [
    ["picked", "move-me.md"], ["renamed", "move-me.md", "moved.md", { clear: true }], ["placed", "moved.md", { was: { name: "move-me.md" }, words: "# Move me\n" }], // words: the browser copy as this tab last read or wrote it
  ]);
  assert.equal(s.store.has("draft:move-me.md"), false, "the old name's draft goes");
  assert.deepEqual([s.script.name, s.script.inBrowser, s.script.savedText], ["moved.md", false, s.ed.text]);
  // A failed write keeps the script where it was and says why.
  const f = setup({ handle: null });
  f.saving.open({ handle: { name: "keep.md" }, name: "keep.md", browser: true, savedText: "", modified: 1 });
  f.files.port.pickSave = async () => ({ name: "x.md", fail: true });
  await f.saving.saveAs();
  assert.deepEqual([f.script.saveError, f.script.saving, f.script.name, f.script.inBrowser], ["The disk is full.", false, "keep.md", true]);
  assert.ok(!f.events.some((e) => e[0] === "renamed" || e[0] === "placed"));
  // A cancelled picker changes nothing.
  s.files.port.pickSave = async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); };
  s.ed.text += "More.\n";
  await s.saving.saveAs();
  assert.equal(s.script.name, "moved.md");
  assert.equal(s.script.saveError, "");
  // Where files can't be picked, a browser script stays and a copy downloads.
  const d = setup({ handle: null });
  d.saving.open({ handle: { name: "b.md" }, name: "b.md", browser: true, savedText: "", modified: 1 });
  await d.saving.saveAs();
  assert.deepEqual(d.files.log, [["download", "b.md", d.ed.text]]);
});

test("saving: another script opened while Save as writes keeps its own file, name, draft and B-roll keys", async () => {
  const s = setup({ handle: null });
  s.files.outside("a.md", "# A\n");
  s.files.outside("b.md", "# B\n");
  s.saving.open({ handle: { name: "a.md" }, name: "a.md", browser: true, savedText: "# A\n", modified: 1 });
  s.ed.text = "# A\n\nMoving.\n";
  s.store.set("draft:a.md", { text: null, at: 1, asks: [{ id: "a" }] });
  s.store.set("draft:b.md", { text: null, at: 1, asks: [{ id: "b" }] });
  const release = s.files.hold("moved.md");
  s.files.port.pickSave = async () => ({ name: "moved.md" });
  const run = s.saving.saveAs();
  await settle();
  const B = { name: "b.md" };
  s.open(B, "# B\n");
  release();
  await run;
  assert.equal(s.files.disk.get("moved.md").text, "# A\n\nMoving.\n", "the picked file is written");
  assert.deepEqual([s.script.handle, s.script.name, s.script.inBrowser, s.script.savedText], [B, "b.md", false, "# B\n"]);
  assert.equal(s.script.fileModified, s.files.disk.get("b.md").lastModified);
  assert.ok(!s.events.some((e) => e[0] === "renamed"), "no draft or B-roll link moves with the other script open");
  assert.ok(!s.events.some((e) => e[0] === "placed" && e[2].was), "the browser copy of A stays");
  assert.deepEqual(s.store.get("draft:b.md"), { text: null, at: 1, asks: [{ id: "b" }] });
  assert.deepEqual(s.store.get("draft:a.md"), { text: null, at: 1, asks: [{ id: "a" }] });
  s.ed.text = "# B\n\nBee.\n";
  await s.saving.save();
  assert.equal(s.files.disk.get("b.md").text, "# B\n\nBee.\n");
  assert.equal(s.files.disk.get("moved.md").text, "# A\n\nMoving.\n");
});

test("saving: after a Save as that landed with another script open, that script's waiting click runs; a failed write says nothing there", async () => {
  const s = setup({ handle: null });
  s.files.outside("a.md", "# A\n");
  s.files.outside("b.md", "# B\n");
  s.saving.open({ handle: { name: "a.md" }, name: "a.md", browser: true, savedText: "# A\n", modified: 1 });
  const release = s.files.hold("moved.md");
  s.files.port.pickSave = async () => ({ name: "moved.md" });
  const run = s.saving.saveAs();
  await settle();
  const B = { name: "b.md" };
  s.open(B, "# B\n");
  s.ed.text = "# B\n\nClicked.\n";
  s.saving.save(); // Ctrl+S on B while A's file is written
  release();
  await run;
  await until(() => !s.script.saving && s.files.disk.get("b.md").text.includes("Clicked."));
  assert.deepEqual(B.asked, [true], "B's click keeps its flags");
  // The same with a write that fails after B opened: B shows no error and nothing moves.
  const f = setup({ handle: null });
  f.saving.open({ handle: { name: "a.md" }, name: "a.md", browser: true, savedText: "", modified: 1 });
  const target = { name: "moved.md" }, go = f.files.hold("moved.md");
  f.files.port.pickSave = async () => target;
  const failing = f.saving.saveAs();
  await settle();
  f.files.outside("b.md", "# B\n");
  f.open({ name: "b.md" }, "# B\n");
  target.fail = true;
  go();
  await failing;
  assert.deepEqual([f.script.saveError, f.script.name], ["", "b.md"]);
  assert.ok(!f.events.some((e) => e[0] === "placed" || e[0] === "renamed"));
});

test("saving: scripts left one after another while Save as writes each get their own save, or a draft", async () => {
  for (const refuse of [false, true]) {
    const s = setup({ handle: null });
    for (const n of ["a.md", "b.md", "c.md"]) s.files.outside(n, `# ${n}\n`);
    s.saving.open({ handle: { name: "a.md" }, name: "a.md", browser: true, savedText: "# a.md\n", modified: 1 });
    const release = s.files.hold("moved.md");
    s.files.port.pickSave = async () => ({ name: "moved.md" });
    const run = s.saving.saveAs();
    await settle();
    const B = { name: "b.md", fail: refuse }, C = { name: "c.md" };
    s.open(B, "# b.md\n");
    s.ed.text = "# b.md\n\nBee.\n";
    s.saving.save();
    s.open(C, "# c.md\n");
    s.ed.text = "# c.md\n\nSea.\n";
    s.saving.save();
    s.time.t = 88_000;
    release();
    await run;
    await until(() => !s.script.saving);
    assert.equal(s.files.disk.get("c.md").text, "# c.md\n\nSea.\n");
    assert.deepEqual(s.saving.queued(), []);
    if (refuse) {
      assert.equal(s.files.disk.get("b.md").text, "# b.md\n");
      assert.deepEqual(s.store.get("draft:b.md"), { text: "# b.md\n\nBee.\n", at: 88_000, asks: [] });
    } else assert.equal(s.files.disk.get("b.md").text, "# b.md\n\nBee.\n");
  }
});

test("saving: a Ctrl+S on the demo that waits for its Save as never saves or renames another script without a file", async () => {
  const s = setup({ handle: null });
  s.open(null, "# Demo\n");
  s.ed.text = "# Demo\n\nMoving.\n";
  const release = s.files.hold("moved.md");
  s.files.port.pickSave = async () => ({ name: "moved.md" });
  const run = s.saving.saveAs();
  await settle();
  s.ed.text = "# Demo\n\nMoving.\n\nPressed.\n";
  s.saving.save(); // Ctrl+S on the demo while its file is written: it waits, with no file of its own
  s.time.t = 77_000;
  // Leaving the demo, the app keeps its draft (persistDraft in loadText), then opens another script without a file.
  s.store.set("draft:demo.md", { text: s.ed.text, at: s.time.t, asks: [] });
  s.open(null, "# Other\n");
  release();
  await run;
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("moved.md").text, "# Demo\n\nMoving.\n", "the picked file holds the text from the click");
  assert.equal(s.files.disk.has("from-title.md"), false, "the other script is not saved into the browser");
  assert.ok(!s.events.some((e) => e[0] === "renamed"), "nothing is renamed");
  assert.deepEqual([s.script.name, s.script.handle, s.script.inBrowser], ["demo.md", null, false]);
  assert.deepEqual(s.store.get("draft:demo.md"), { text: "# Demo\n\nMoving.\n\nPressed.\n", at: 77_000, asks: [] }, "the demo's newer words stay in its draft");
  assert.deepEqual(s.saving.queued(), []);
});

test("saving: a waiting Ctrl+S without a file never replaces a newer draft the app kept when the script was left", async () => {
  const s = setup({ handle: null });
  s.open(null, "# Demo\n");
  s.ed.text = "# Demo\n\nMoving.\n";
  const release = s.files.hold("moved.md");
  s.files.port.pickSave = async () => ({ name: "moved.md" });
  const run = s.saving.saveAs();
  await settle();
  s.ed.text = "# Demo\n\nMoving.\n\nPressed.\n";
  s.time.t = 70_000;
  s.saving.save(); // Ctrl+S while the file is written
  s.ed.text += "\nTyped after.\n";
  s.time.t = 71_000;
  // Leaving the demo, the app keeps its draft first (persistDraft in loadText), then opens the other script.
  s.store.set("draft:demo.md", { text: s.ed.text, at: s.time.t, asks: [{ id: "q" }] });
  s.open(null, "# Other\n");
  release();
  await run;
  await until(() => !s.script.saving);
  assert.deepEqual(s.store.get("draft:demo.md"), { text: "# Demo\n\nMoving.\n\nPressed.\n\nTyped after.\n", at: 71_000, asks: [{ id: "q" }] }, "the words typed after the Ctrl+S stay in the draft");
});

test("saving: a waiting Ctrl+S without a file brings back no words the person took out before leaving", async () => {
  for (const kept of [{ text: null, at: 71_000, asks: [{ id: "q" }] }, null]) {
    const s = setup({ handle: null });
    s.open(null, "# Demo\n");
    s.ed.text = "# Demo\n\nMoving.\n";
    const release = s.files.hold("moved.md");
    s.files.port.pickSave = async () => ({ name: "moved.md" });
    const run = s.saving.saveAs();
    await settle();
    s.ed.text = "# Demo\n\nMoving.\n\nPressed.\n";
    s.time.t = 70_000;
    s.saving.save();
    s.ed.text = "# Demo\n"; // undone back to the saved text
    s.time.t = 71_000;
    // Nothing unsaved: the app keeps a draft without text (open asks), or none.
    if (kept) s.store.set("draft:demo.md", kept); else s.store.delete("draft:demo.md");
    s.open(null, "# Other\n");
    release();
    await run;
    await until(() => !s.script.saving);
    assert.deepEqual(s.store.get("draft:demo.md") ?? null, kept, "the Ctrl+S words do not come back as unsaved changes");
  }
});

test("saving: a Ctrl+S on the demo that waits for another script's write never runs on the next script without a file", async () => {
  const s = setup();
  const release = s.files.hold("a.md");
  s.ed.text = "# A\n\nWriting.\n";
  const run = s.saving.save(); // a.md is written
  await settle();
  s.open(null, "# Demo\n");
  s.ed.text = "# Demo\n\nPressed.\n";
  s.saving.save(); // Ctrl+S on the demo waits, with no file of its own
  s.store.set("draft:demo.md", { text: s.ed.text, at: 1, asks: [] }); // kept on leaving (loadText)
  s.open(null, "# Other\n");
  release();
  await run;
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nWriting.\n");
  assert.equal(s.files.disk.has("from-title.md"), false, "nothing is saved into the browser");
  assert.ok(!s.events.some((e) => e[0] === "renamed"));
  assert.deepEqual(s.store.get("draft:demo.md"), { text: "# Demo\n\nPressed.\n", at: 1, asks: [] });
  assert.deepEqual(s.saving.queued(), []);
});

test("saving: Ctrl+S where neither the browser nor a file picker can save downloads the script", async () => {
  const s = setup({ handle: null });
  s.open(null, "# Demo\n");
  s.ed.text = "# Demo\n\nTyped.\n";
  const plain = createSaving({ ...s.ports, browser: null });
  s.time.t = 90_000;
  await plain.save();
  assert.deepEqual(s.files.log, [["download", "demo.md", "# Demo\n\nTyped.\n"]]);
  assert.deepEqual([s.script.savedText, s.script.fileModified, s.script.handle], ["# Demo\n\nTyped.\n", 90_000, null]);
});

test("saving: drafts are kept by script name, and move with a rename", () => {
  const { saving, store } = setup();
  saving.drafts.set("a.md", { text: "t", at: 5, asks: [] });
  assert.deepEqual(store.get("draft:a.md"), { text: "t", at: 5, asks: [] });
  assert.deepEqual(saving.drafts.get("a.md"), { text: "t", at: 5, asks: [] });
  saving.drafts.move("a.md", "b.md");
  assert.equal(saving.drafts.get("a.md"), null);
  assert.deepEqual(saving.drafts.get("b.md"), { text: "t", at: 5, asks: [] });
  saving.drafts.del("b.md");
  assert.equal(store.size, 0);
});
test("saving: a draft that can't be written under its new key stays under the old one", () => {
  const s = setup();
  s.saving.drafts.set("script.md", { text: "unsaved", at: 5, asks: [] });
  s.ports.drafts.set = () => false; // local storage is full
  assert.equal(s.saving.drafts.move("script.md", "file:a"), false);
  assert.deepEqual(s.store.get("draft:script.md"), { text: "unsaved", at: 5, asks: [] });
});

// These tests pause or refuse a move. The real holding folder is covered in deleted-scripts.test.mjs.
const holdIn = dir => async (chosen, verify) => {
  await verify();
  await dir.removeEntry(chosen.name);
  return { id: "held", name: chosen.name };
};
const copyHandle = (name, text, lastModified = 1) => ({
  kind: "file", name, isSameEntry: async other => name === other.name,
  getFile: async () => new File([text], name, { lastModified }),
});

test("saving: a browser copy left behind is deleted by a later listing; two listings at once never delete a script that took the freed name", async () => {
  const store = new Map(), files = new Map([["stuck.md", "old copy"]]);
  let refuse = true, gate = null;
  const dir = {
    async removeEntry(name) { if (refuse) throw Object.assign(new Error("in use"), { name: "NoModificationAllowedError" }); if (!files.has(name)) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); files.delete(name); },
    async getFileHandle(name) { if (!files.has(name)) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); return copyHandle(name, files.get(name)); },
  };
  const ports = { hold: holdIn(dir), store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => { if (gate) await gate; return dir; } };
  const copies = createLeftCopies(ports);
  await copies.afterMove("stuck.md", "old copy");
  assert.deepEqual(copies.names(), ["stuck.md"], "a refused delete keeps the name");
  refuse = false;
  // Listing A found the copy and stops for a moment; listing B (or another tab) deletes it and frees the name.
  let open;
  gate = new Promise((r) => { open = r; });
  const a = copies.listed(["stuck.md"], new Set(["stuck.md"]));
  gate = null;
  await copies.listed(["stuck.md"], new Set(["stuck.md"]));
  assert.deepEqual([copies.names(), files.has("stuck.md")], [[], false]);
  files.set("stuck.md", "a new script"); // a new script may take the name now
  open();
  await a;
  assert.equal(files.get("stuck.md"), "a new script", "the slower listing leaves the new script alone");
  // A full listing frees the names whose copy went some other way (an older tab, cleared storage), and deletes the rest.
  refuse = true;
  files.set("kept.md", "copy"); files.set("other.md", "a script");
  await copies.afterMove("kept.md", "copy");
  store.set("movedCopies", [...copies.names(), "gone.md", "later.md"]); // gone.md: kept, and its copy went some other way
  refuse = false;
  await copies.listed(["kept.md", "gone.md"], new Set(["kept.md", "other.md", "stuck.md"]));
  assert.deepEqual([copies.names(), files.has("kept.md"), files.has("other.md")], [["later.md"], false, true], "a name added after the listing started stays");
});

test("saving: a second cleanup waits until the first has freed the name, and leaves a script that took it alone", async () => {
  const store = new Map([["movedCopies", ["stuck.md"]], ["movedCopyPrints", { "stuck.md": await fingerprint("old copy") }]]), files = new Map([["stuck.md", "old copy"]]);
  let held = null;
  const dir = { async getFileHandle(name) { if (!files.has(name)) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); return copyHandle(name, files.get(name)); }, async removeEntry(name) {
    if (!held) { let open; held = { done: new Promise((r) => { open = r; }), open }; await held.done; } // the first delete waits
    if (!files.has(name)) throw Object.assign(new Error("gone"), { name: "NotFoundError" });
    files.delete(name);
  } };
  const copies = createLeftCopies({ hold: holdIn(dir), store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir, locks: tabLocks() });
  const a = copies.listed(["stuck.md"], new Set(["stuck.md"]));
  const b = copies.listed(["stuck.md"], new Set(["stuck.md"]));
  for (let i = 0; i < 20; i++) await settle();
  let taken = false;
  if (!copies.names().includes("stuck.md")) { files.set("stuck.md", "a new script"); taken = true; } // a new script may take the name once it is free
  held.open();
  await Promise.all([a, b]);
  assert.equal(taken, false, "the name stays kept until the waiting delete is done");
  assert.deepEqual([files.has("stuck.md"), copies.names()], [false, []]);
});

test("saving: a listing frees a name only when its copy is really gone, also if the name was kept again meanwhile", async () => {
  const store = new Map([["movedCopies", ["x.md"]]]), files = new Map();
  const dir = {
    async removeEntry(name) { throw Object.assign(new Error("in use"), { name: "NoModificationAllowedError" }); },
    async getFileHandle(name) { if (!files.has(name)) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); return { name }; },
  };
  const copies = createLeftCopies({ store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir });
  // The listing started with x.md kept and did not find it; meanwhile another script's copy x.md was left behind again.
  files.set("x.md", "a newer copy");
  await copies.listed(["x.md"], new Set());
  assert.deepEqual(copies.names(), ["x.md"], "the newer copy keeps its name kept");
  files.delete("x.md");
  await copies.listed(["x.md"], new Set());
  assert.deepEqual(copies.names(), []);
});

test("saving: a listing never shows a left-behind copy that another cleanup deleted while it walked the folder", async () => {
  const store = new Map([["movedCopies", ["stuck.md"]]]), files = new Map([["stuck.md", "old copy"], ["a.md", "a script"]]);
  const handle = (name) => ({ kind: "file", name, async getFile() { if (!files.has(name)) throw notFound(); return { lastModified: 5 }; } });
  let pause = null;
  const dir = {
    async *values() { for (const name of ["stuck.md", "a.md"]) { if (pause) await pause.wait; yield handle(name); } },
    async removeEntry(name) { if (!files.has(name)) throw notFound(); files.delete(name); },
    async getFileHandle(name) { if (!files.has(name)) throw notFound(); return handle(name); },
  };
  const copies = createLeftCopies({ store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir });
  // The walk stops before it yields stuck.md; meanwhile another cleanup deletes the copy and frees the name.
  let go;
  pause = { wait: new Promise((r) => { go = r; }) };
  const listing = copies.list();
  await settle();
  pause = null;
  files.delete("stuck.md");
  store.set("movedCopies", []);
  go();
  const rows = await listing;
  assert.deepEqual(rows.map((r) => r.name), ["a.md"], "the deleted copy is not listed");
  // A new script that took the name is listed with its own file.
  files.set("stuck.md", "a new script");
  assert.deepEqual((await copies.list()).map((r) => [r.name, r.at]), [["stuck.md", 5], ["a.md", 5]]);
});

test("saving: a listing keeps a script it can't read the time of, and still shows the scripts when a cleanup fails", async () => {
  const store = new Map([["movedCopies", ["stuck.md"]]]);
  const handle = (name, fail) => ({ kind: "file", name, async getFile() { if (fail) throw Object.assign(new Error("denied"), { name: fail }); return { lastModified: 9 }; } });
  let calls = 0;
  const dir = { async *values() { yield handle("stuck.md"); yield handle("a.md"); yield handle("b.md", "NotAllowedError"); } };
  const copies = createLeftCopies({ store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => { if (++calls > 1) throw new Error("storage went away"); return dir; } });
  assert.deepEqual((await copies.list()).map((r) => [r.name, r.at]), [["a.md", 9], ["b.md", 0]]);
  assert.deepEqual(copies.names(), ["stuck.md"], "the copy's name stays kept for the next listing");
});

test("saving: a folder walk that fails partway still shows the scripts found so far, and frees no kept name", async () => {
  const store = new Map([["movedCopies", ["gone.md"]]]);
  const dir = { async *values() { yield { kind: "file", name: "a.md", async getFile() { return { lastModified: 3 }; } }; throw new Error("the folder stopped listing"); } };
  const copies = createLeftCopies({ store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir });
  assert.deepEqual((await copies.list()).map((r) => r.name), ["a.md"]);
  assert.deepEqual(copies.names(), ["gone.md"], "a partial walk is no proof the copy is gone");
});

test("saving: a left-behind copy that was saved into after the move is kept and shows again on the listing that finds it", async () => {
  const store = new Map(), files = new Map([["moved.md", { text: "at the move", lastModified: 100 }], ["other.md", { text: "untouched", lastModified: 100 }]]);
  let refuse = true;
  const handle = (name) => copyHandle(name, files.get(name).text, files.get(name).lastModified);
  const dir = {
    async *values() { for (const name of [...files.keys()]) yield handle(name); },
    async removeEntry(name) { if (refuse) throw Object.assign(new Error("in use"), { name: "NoModificationAllowedError" }); if (!files.has(name)) throw notFound(); files.delete(name); },
    async getFileHandle(name) { if (!files.has(name)) throw notFound(); return handle(name); },
  };
  const copies = createLeftCopies({ hold: holdIn(dir), store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir });
  await copies.afterMove("moved.md", "at the move");
  await copies.afterMove("other.md", "untouched");
  assert.deepEqual(copies.names(), ["moved.md", "other.md"]);
  assert.deepEqual(store.get("movedCopyPrints"), { "moved.md": await fingerprint("at the move"), "other.md": await fingerprint("untouched") }, "kept with the fingerprint of its words, never the words");
  // Newer words were saved into the browser copy since (the file's time says nothing: it is the same here), and the
  // other copy was written again with the words it had (a newer time).
  files.set("moved.md", { text: "newer words", lastModified: 100 });
  files.set("other.md", { text: "untouched", lastModified: 300 });
  refuse = false;
  const rows = await copies.list();
  assert.equal(files.get("moved.md")?.text, "newer words", "the copy with newer words is not deleted");
  assert.equal(files.has("other.md"), false, "an unchanged copy goes");
  assert.deepEqual([copies.names(), store.get("movedCopyPrints")], [[], {}], "both names are free, with their fingerprints");
  assert.deepEqual(rows.map((r) => [r.name, r.at, r.browser]), [["moved.md", 100, true]], "the listing that found it changed shows it as a browser script");
  assert.deepEqual((await copies.list()).map((r) => r.name), ["moved.md"], "and so does the next one, once");
});

// Two tabs of one browser: one scripts folder, one local storage and one lock manager between them. `hooks.remove(name)`
// runs as a delete starts (after the cleanup found the copy unchanged); `hooks.read(name)` may refuse a read.
// `kept`: the copies left behind already, each with its words as the tab that moved it knew them.
async function tabs(files, kept = {}) {
  const prints = {};
  for (const [name, words] of Object.entries(kept)) prints[name] = await fingerprint(words);
  const store = new Map([["movedCopies", Object.keys(kept)], ["movedCopyPrints", prints]]), locks = tabLocks(), hooks = {};
  const handle = (name) => ({
    kind: "file", name, isSameEntry: async (other) => name === other.name,
    async getFile() {
      if (!files.has(name)) throw notFound();
      hooks.read?.(name);
      const f = files.get(name);
      return new File([f.text], name, { lastModified: f.lastModified });
    },
  });
  const dir = {
    async *values() { for (const name of [...files.keys()]) yield handle(name); },
    async removeEntry(name) { await hooks.remove?.(name); if (!files.has(name)) throw notFound(); files.delete(name); },
    async getFileHandle(name) { if (!files.has(name)) throw notFound(); return handle(name); },
  };
  const tab = (write) => createLeftCopies({ hold: holdIn(dir), store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir, locks, ...(write ? { write } : {}) });
  // A tab's save into a browser script, as writeHandle does it: a file that is gone can't be written.
  const write = (name, text, lastModified) => async () => { if (!files.has(name)) throw notFound(); files.set(name, { text, lastModified }); };
  return { store, hooks, tab, write, dir };
}

test("saving, two tabs: a browser copy another tab has open is never deleted, not by the move and not by a cleanup; it shows again with that tab's words once the tab leaves it", async () => {
  const files = new Map([["x.md", { text: "at the move", lastModified: 100 }], ["same.md", { text: "never changed", lastModified: 100 }]]);
  const { tab, write } = await tabs(files);
  const a = tab(), b = tab(), c = tab();
  // Tabs A and B have the browser script x.md open; tab A moves it to a file.
  a.open("x.md");
  b.open("x.md");
  await a.open(null);
  await a.afterMove("x.md", "at the move");
  assert.equal(files.get("x.md")?.text, "at the move", "the move leaves the copy tab B has open");
  assert.deepEqual(a.names(), ["x.md"], "its name is kept off the list");
  // Tab B keeps saving into it; cleanups from tab A (and from tab B's own switcher) leave it alone.
  assert.deepEqual((await a.list()).map((r) => r.name), ["same.md"]);
  await b.saving("x.md", write("x.md", "tab B's words", 200));
  assert.deepEqual([(await a.list()).map((r) => r.name), (await b.list()).map((r) => r.name)], [["same.md"], ["same.md"]]);
  assert.equal(files.get("x.md")?.text, "tab B's words");
  // Tab B leaves the script: the next listing shows it again, as a browser script with tab B's words.
  await b.open("other.md");
  assert.deepEqual((await a.list()).map((r) => [r.name, r.at]), [["same.md", 100], ["x.md", 200]]);
  assert.deepEqual([files.get("x.md")?.text, a.names()], ["tab B's words", []]);
  // A copy nobody saved into goes once the other tab has left it.
  a.open("same.md");
  c.open("same.md");
  await a.open(null);
  await a.afterMove("same.md", "never changed");
  assert.deepEqual([files.has("same.md"), a.names()], [true, ["same.md"]], "kept while tab C has it open");
  await c.open(null);
  assert.deepEqual((await a.list()).map((r) => r.name), ["x.md"]);
  assert.deepEqual([files.has("same.md"), a.names()], [false, []], "deleted by the next listing");
});

test("saving, two tabs: a copy saved into before the move is not the script that moved: it stays, by the moving tab's own words for it", async () => {
  const files = new Map([["early.md", { text: "tab B saved this and left", lastModified: 200 }], ["open.md", { text: "tab B saved this and has it open", lastModified: 200 }]]);
  const { tab, store } = await tabs(files);
  const a = tab(), b = tab();
  // Tab A last read both scripts with other words; tab B saved into them since. Nobody has early.md open now.
  a.open("early.md");
  await a.open(null);
  await a.afterMove("early.md", "as tab A last read it");
  assert.deepEqual([files.get("early.md")?.text, a.names()], ["tab B saved this and left", []], "kept, and listed as a browser script");
  assert.deepEqual((await a.list()).map((r) => r.name), ["early.md", "open.md"]);
  // Tab B still has open.md open: the fingerprint kept with the name is of tab A's words, not of the copy's.
  b.open("open.md");
  a.open("open.md");
  await a.open(null);
  await a.afterMove("open.md", "as tab A last read it");
  assert.deepEqual([a.names(), store.get("movedCopyPrints")], [["open.md"], { "open.md": await fingerprint("as tab A last read it") }]);
  await b.open(null);
  assert.deepEqual((await a.list()).map((r) => r.name), ["early.md", "open.md"], "shown again once tab B leaves it");
  assert.equal(files.get("open.md")?.text, "tab B saved this and has it open");
});

test("saving, two tabs: a save into a copy and a cleanup of it never cross: a running save keeps the copy, a save that comes during the delete waits and is refused", async () => {
  const files = new Map([["x.md", { text: "at the move", lastModified: 100 }]]);
  const { tab, write, hooks, store } = await tabs(files, { "x.md": "at the move" });
  const a = tab(), b = tab();
  // Tab B left x.md, and its last save is still running when tab A's listing comes by.
  let land;
  const running = b.saving("x.md", async () => { await new Promise((r) => { land = r; }); await write("x.md", "the last words", 200)(); });
  await settle();
  hooks.remove = (name) => { assert.notEqual(name, "x.md", "no delete while a save into the copy runs"); };
  await a.list();
  assert.equal(files.has("x.md"), true);
  land();
  await running;
  // A save that starts while the cleanup is between "unchanged" and the delete waits for it, then finds no file:
  // the tab shows it could not save (or keeps a draft), and no words land in a file about to be deleted.
  files.set("y.md", { text: "at the move", lastModified: 100 });
  store.set("movedCopies", ["x.md", "y.md"]);
  store.set("movedCopyPrints", { "x.md": await fingerprint("at the move"), "y.md": await fingerprint("at the move") });
  const order = [];
  let late;
  hooks.remove = async (name) => {
    if (name !== "y.md") return;
    late = b.saving("y.md", async () => { order.push("save"); await write("y.md", "too late", 300)(); });
    for (let i = 0; i < 5; i++) await settle();
    order.push("delete");
  };
  const rows = await a.list();
  await assert.rejects(late, { name: "NotFoundError" });
  assert.deepEqual(order, ["delete", "save"]);
  assert.deepEqual([rows.map((r) => r.name), files.get("x.md")?.text, files.has("y.md"), a.names()], [["x.md"], "the last words", false, []]);
});

test("saving: a left-behind copy that can't be read once stays kept and is tried again, not shown as a second script", async () => {
  const files = new Map([["x.md", { text: "unchanged", lastModified: 100 }]]);
  const { tab, hooks, store } = await tabs(files, { "x.md": "unchanged" });
  const copies = tab();
  hooks.read = () => { hooks.read = null; throw Object.assign(new Error("busy"), { name: "NotReadableError" }); };
  assert.deepEqual((await copies.list()).map((r) => r.name), []);
  assert.deepEqual([copies.names(), store.get("movedCopyPrints"), files.has("x.md")], [["x.md"], { "x.md": await fingerprint("unchanged") }, true], "kept, with its fingerprint, for the next listing");
  assert.deepEqual((await copies.list()).map((r) => r.name), []);
  assert.deepEqual([copies.names(), files.has("x.md")], [[], false], "the unchanged copy goes on the next listing");
  // The same on the move itself: the copy is kept for later, not left as a second script.
  files.set("y.md", { text: "moved", lastModified: 100 });
  hooks.read = () => { hooks.read = null; throw Object.assign(new Error("busy"), { name: "NotReadableError" }); };
  await copies.afterMove("y.md", "moved");
  assert.deepEqual([copies.names(), files.has("y.md")], [["y.md"], true]);
  assert.deepEqual((await copies.list()).map((r) => r.name), []);
  assert.equal(files.has("y.md"), false);
});

test("saving: tabLocks stands in for navigator.locks in one tab: shared holders together, an exclusive one alone, in order, and ifAvailable never waits", async () => {
  const locks = tabLocks(), log = [];
  const hold = (name, mode, label) => { let end; const done = locks.request(name, { mode }, async () => { log.push(label); await new Promise((r) => { end = r; }); return label; }); return { done, end: () => end() }; };
  const s1 = hold("n", "shared", "s1"), s2 = hold("n", "shared", "s2");
  await settle();
  assert.deepEqual(log, ["s1", "s2"]);
  assert.equal(await locks.request("n", { ifAvailable: true }, (l) => l), null, "not available while shared holders have it");
  assert.equal((await locks.request("n", { mode: "shared", ifAvailable: true }, (l) => l?.mode)), "shared");
  const x = hold("n", "exclusive", "x"), s3 = hold("n", "shared", "s3");
  await settle();
  assert.deepEqual(log, ["s1", "s2"], "the exclusive request waits, and the shared one behind it too");
  s1.end(); s2.end();
  assert.deepEqual(await Promise.all([s1.done, s2.done]), ["s1", "s2"]);
  await settle();
  assert.deepEqual(log, ["s1", "s2", "x"]);
  x.end();
  await x.done;
  await settle();
  assert.deepEqual(log, ["s1", "s2", "x", "s3"]);
  s3.end();
  await s3.done;
  assert.equal(await locks.request("n", { ifAvailable: true }, (l) => l?.mode), "exclusive", "free again; a request without a mode is exclusive");
  await assert.rejects(locks.request("n", async () => { throw new Error("inside"); }), /inside/);
  assert.equal(await locks.request("n", () => "after a failure"), "after a failure");
});

test("saving: a save still runs, once, where the lock can't be asked for; and leaving a script before its lock came frees it", async () => {
  const refused = { request: async () => { throw Object.assign(new Error("no locks here"), { name: "SecurityError" }); } };
  const copies = createLeftCopies({ store: { get: () => null, set: () => {} }, dir: async () => ({}), locks: refused });
  let runs = 0;
  assert.equal(await copies.saving("a.md", async () => { runs++; return "written"; }), "written");
  await assert.rejects(createLeftCopies({ store: { get: () => null, set: () => {} }, dir: async () => ({}) }).saving("a.md", async () => { runs++; throw new Error("The disk is full."); }), /disk is full/);
  assert.equal(runs, 2, "a save that fails is not run a second time");
  await copies.open("a.md"); // never rejects
  // Opened and left at once, before the lock was granted: nothing stays held.
  const locks = tabLocks(), quick = createLeftCopies({ store: { get: () => null, set: () => {} }, dir: async () => ({}), locks });
  quick.open("b.md");
  await quick.open(null);
  assert.equal(await locks.request("script-editor:script:b.md", { ifAvailable: true }, (l) => !!l), true);
});

test("saving: every save into a browser script holds its name from its start to the end of its write, also the save of a script the person just left", async () => {
  const s = setup();
  const held = [];
  let inside = 0;
  s.ports.files.held = async (name, fn) => { held.push(name); inside++; try { return await fn(); } finally { inside--; } };
  const write = s.files.port.write;
  s.files.port.write = async (h, t) => { if (h.name !== "disk.md") assert.equal(inside > 0, true, `${h.name} is written while its name is held`); return write(h, t); };
  const openBrowser = (name, text) => { s.files.outside(name, text); s.ed.doc = { id: name }; s.ed.text = text; s.saving.open({ handle: { name }, name, browser: true, savedText: text, modified: s.files.disk.get(name).lastModified }); };
  // Leaving a browser script with words not saved yet, as loadText does: flush, then open the next script.
  openBrowser("a2.md", "# A\n");
  s.ed.text = "# A\n\nOne. Two.\n";
  s.saving.flush();
  assert.deepEqual(held, ["a2.md"], "the name is held before the script is left, with no wait in between");
  openBrowser("b.md", "# B\n");
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("a2.md").text, "# A\n\nOne. Two.\n");
  // A save that waited while another ran, for a script left meanwhile, holds its name too.
  const release = s.files.hold("b.md");
  s.ed.text = "# B\n\nFirst.\n";
  s.saving.save();
  s.ed.text = "# B\n\nSecond.\n";
  s.saving.save();
  // A file on the computer is saved without a hold: no browser copy is deleted under its name's lock for it.
  s.files.outside("disk.md", "# Disk\n");
  s.open({ name: "disk.md" }, "# Disk\n");
  release();
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("b.md").text, "# B\n\nSecond.\n");
  s.ed.text = "# Disk\n\nMore.\n";
  await s.saving.save();
  assert.equal(s.files.disk.get("disk.md").text, "# Disk\n\nMore.\n");
  assert.deepEqual(held, ["a2.md", "b.md", "b.md"]);
  // The same for a file on the computer the person left while a save of it waited.
  const releaseDisk = s.files.hold("disk.md");
  s.ed.text = "# Disk\n\nFirst.\n";
  s.saving.save();
  s.ed.text = "# Disk\n\nSecond.\n";
  s.saving.save();
  openBrowser("c.md", "# C\n");
  releaseDisk();
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("disk.md").text, "# Disk\n\nSecond.\n");
  assert.deepEqual(held, ["a2.md", "b.md", "b.md"], "the left file's save ran without a hold");
});

test("saving: a name kept without a fingerprint (kept before copies had one) is never deleted: its copy shows again; a name whose copy is gone is freed with its fingerprint", async () => {
  const files = new Map([["old.md", { text: "before the upgrade", lastModified: 50 }]]);
  const { tab, store } = await tabs(files, { "old.md": "before the upgrade" });
  const copies = tab();
  store.set("movedCopyPrints", {});
  store.set("movedCopyTimes", { "old.md": 50 }); // a file time kept by an earlier build proves nothing
  assert.deepEqual((await copies.list()).map((r) => [r.name, r.at, r.browser]), [["old.md", 50, true]]);
  assert.deepEqual([files.get("old.md")?.text, copies.names()], ["before the upgrade", []]);
  // A kept name whose copy went some other way (an older tab, cleared storage): the name and its fingerprint are freed.
  store.set("movedCopies", ["gone.md"]);
  store.set("movedCopyPrints", { "gone.md": await fingerprint("gone") });
  await copies.listed(["gone.md"], new Set());
  assert.deepEqual([copies.names(), store.get("movedCopyPrints")], [[], {}]);
});

test("saving: the changed-on-disk check goes by the file's words, never by its time", async () => {
  const s = setup();
  const at = s.files.disk.get("a.md").lastModified;
  // Other words under the very time this tab knows (a time it read after its own write may be another tab's): a change.
  s.files.disk.set("a.md", { text: "# A\n\nAnother tab's words.\n", lastModified: at });
  s.ed.text = "# A\n\nOne. Mine.\n";
  await s.saving.save({ auto: true });
  assert.equal(s.script.conflict, true, "the same file time hides no change");
  assert.deepEqual(s.events.filter((e) => e[0] === "conflict"), [["conflict", at]]);
  assert.equal(s.files.disk.get("a.md").text, "# A\n\nAnother tab's words.\n", "the other words are not written over");
  // An older time with other words (a file put back from a backup) is a change too.
  const o = setup();
  o.files.disk.set("a.md", { text: "# A\n\nFrom the backup.\n", lastModified: 1 });
  o.ed.text = "# A\n\nOne. Mine.\n";
  await o.saving.save();
  assert.deepEqual([o.script.conflict, o.files.disk.get("a.md").text], [true, "# A\n\nFrom the backup.\n"]);
  // A script opened without a file time is checked like any other.
  const z = setup();
  z.saving.open({ handle: { name: "a.md" }, name: "a.md", savedText: "# A\n\nOne.\n", modified: 0 });
  z.files.outside("a.md", "# A\n\nElsewhere.\n");
  z.ed.text = "# A\n\nOne. Mine.\n";
  await z.saving.save({ auto: true });
  assert.deepEqual([z.script.conflict, z.files.disk.get("a.md").text], [true, "# A\n\nElsewhere.\n"]);
  // Words a file can't hold as typed (half of a character pair) come back from the file as "\ufffd": the same words, no change.
  const u = setup({ text: "# A\n\nOdd \ud83d here.\n" });
  u.files.disk.set("a.md", { text: "# A\n\nOdd \ufffd here.\n", lastModified: 5 });
  u.ed.text = "# A\n\nOdd \ud83d here. More.\n";
  await u.saving.save({ auto: true });
  assert.deepEqual([u.script.conflict, u.files.disk.get("a.md").text], [false, "# A\n\nOdd \ud83d here. More.\n"]);
  // Words that came with a byte-order mark in front (a script an agent handed over): a file is read without the mark.
  const m = setup({ text: "\ufeff# A\n\nOne.\n" });
  m.files.disk.set("a.md", { text: await new Blob(["\ufeff# A\n\nOne.\n"]).text(), lastModified: 5 });
  assert.equal(m.files.disk.get("a.md").text, "# A\n\nOne.\n");
  m.ed.text = "# A\n\nOne. More.\n";
  await m.saving.save({ auto: true });
  assert.deepEqual([m.script.conflict, m.files.disk.get("a.md").text], [false, "# A\n\nOne. More.\n"]);
});

test("saving: a fingerprint is the SHA-256 of the words as a file holds them", async () => {
  assert.equal(await fingerprint(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await fingerprint("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(await fingerprint("# A\n"), await fingerprint("# A\r\n"));
  assert.equal(await fingerprint("\ud83d"), await fingerprint("\ufffd"), "as the file holds them");
  assert.equal(await fingerprint("\ufeffabc"), await fingerprint("abc"), "a byte-order mark in front is no word");
});

test("saving: a left-behind copy is the script that moved only by its words: the same file time with other words stays, the same words under a newer time go", async () => {
  const files = new Map([["x.md", { text: "tab B's words", lastModified: 100 }], ["y.md", { text: "the words that moved", lastModified: 900 }]]);
  const { tab } = await tabs(files);
  const copies = tab();
  // The moving tab knew x.md as "tab A's words"; whatever time it kept, the copy holds other words now.
  await copies.afterMove("x.md", "tab A's words");
  assert.deepEqual([files.get("x.md")?.text, copies.names()], ["tab B's words", []], "not deleted, and not hidden");
  assert.deepEqual((await copies.list()).map((r) => r.name), ["x.md", "y.md"]);
  await copies.afterMove("y.md", "the words that moved");
  assert.deepEqual([files.has("y.md"), copies.names()], [false, []], "a copy with exactly the words that moved goes");
});

// Two tabs with one browser script open, wired as the app wires them: each tab has its own handle to the one file,
// writeHandle writes it, and the tabs share the browser's locks. `gates.close` and `gates.time` pause that tab's write
// before its words land and before it reads the file's time.
async function sharedScript(name, text) {
  let tick = 100;
  const files = new Map([[name, { text, lastModified: tick }]]), disk = new Map();
  const shared = await tabs(files);
  // A handle goes by its own name, also after the script took another one.
  const handleIn = (map, n, gates = {}) => {
    const h = {
      name: n,
      async createWritable() {
        let data = "";
        return { write: async (t) => { data = t; }, close: async () => { await gates.close; if (map === files && !files.has(h.name)) throw notFound(); map.set(h.name, { text: data, lastModified: ++tick }); } };
      },
      async getFile() { await gates.time; if (!map.has(h.name)) throw notFound(); const f = map.get(h.name); return { lastModified: f.lastModified, text: async () => f.text }; },
    };
    return h;
  };
  const tab = (open = name) => {
    const text = files.get(open).text;
    const copies = shared.tab(), gates = {}, events = [], store = new Map(), handle = handleIn(files, open, gates);
    const script = { handle: null, name: "", savedText: "", fileModified: 0, saving: false, autoSaving: false, saveError: "", needsPermission: false, conflict: false, inBrowser: false, blank: "" };
    const ed = { text };
    const t = { copies, gates, events, script, ed, moved: null, pick: null, drafts: store };
    t.saving = createSaving({
      script,
      editor: { ready: () => true, doc: () => ed, text: () => ed.text, dirty: () => ed.text !== script.savedText, paused: () => false },
      files: {
        write: (h, words) => writeHandle(h, words),
        file: async (h) => { const map = h === handle ? files : disk; if (!map.has(h.name)) throw notFound(); const f = map.get(h.name); return { lastModified: f.lastModified, text: async () => f.text }; },
        permitted: async () => true,
        get pickSave() { return t.pick; },
        download() {},
        held: (n, fn) => copies.saving(n, fn),
      },
      browser: null,
      drafts: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v), del: (k) => store.delete(k) },
      clock: { now: () => tick, later: () => 0, cancel() {} },
      on: {
        status() {}, done() {}, renamed: async (from, to, { place }) => place(), written: (h) => t.written?.(h),
        conflict: (at) => events.push(["conflict", at]),
        // As app.js does: the script lets go of its browser copy's name, then the cleanup looks at the copy.
        placed(h, o) { const freed = copies.open(null); if (o.was) t.moved = freed.then(() => copies.afterMove(o.was.name, o.words)); },
      },
    });
    t.saving.open({ handle, name: open, browser: true, savedText: text, modified: tick });
    copies.open(open);
    return t;
  };
  return { files, disk, tab, moveTo: (n) => async () => handleIn(disk, n) };
}
const ticks = async (n = 30) => { for (let i = 0; i < n; i++) await settle(); };

test("saving, two tabs: saves into one browser script run one at a time: the second waits for the first's whole save, then finds the file changed", async () => {
  const { files, tab } = await sharedScript("x.md", "# X\n");
  const a = tab(), b = tab();
  a.ed.text = "# X\n\nTab A's words.\n";
  b.ed.text = "# X\n\nTab B's words.\n";
  // Both tabs save at the same moment. Tab A's write is held before its words land, and again before it reads the
  // file's time; tab B's write is held before its words land.
  let landA, timeA, landB;
  a.gates.close = new Promise((r) => { landA = r; });
  a.gates.time = new Promise((r) => { timeA = r; });
  b.gates.close = new Promise((r) => { landB = r; });
  a.saving.save();
  await ticks();
  b.saving.save();
  await ticks();
  landA(); // tab A's words are in the file
  await ticks();
  landB(); // before, tab B's words landed here: after tab A's write, before tab A read the file's time as its own
  await ticks();
  timeA();
  await until(() => !a.script.saving && !b.script.saving);
  assert.equal(files.get("x.md").text, "# X\n\nTab A's words.\n", "tab B's save waited for tab A's, and did not write over words it never saw");
  assert.deepEqual([b.script.conflict, b.script.savedText, b.events.map((e) => e[0])], [true, "# X\n", ["conflict"]], "tab B is told the file changed, and knows its words are not saved");
  assert.deepEqual([a.script.conflict, a.script.savedText, a.script.fileModified], [false, "# X\n\nTab A's words.\n", files.get("x.md").lastModified]);
});

test("saving, two tabs: a save that waited while its script took another name, and was then left, holds the file's own name: the other tab's save waits for it", async () => {
  const { files, tab } = await sharedScript("x.md", "# X\n");
  const a = tab();
  // Tab A's first save is on its way, and a second one waits behind it.
  let land1, land2;
  a.gates.close = new Promise((r) => { land1 = r; });
  a.ed.text = "# Y\n\nFirst.\n";
  a.saving.save();
  await ticks();
  a.ed.text = "# Y\n\nSecond.\n";
  a.saving.save();
  // As the first save lands, the script follows its title to y.md (app.js followTitle), and the person opens another
  // script before that save is through. The waiting save's write is held before its words land.
  a.written = async (handle) => {
    files.set("y.md", files.get("x.md"));
    files.delete("x.md");
    handle.name = "y.md";
    a.script.name = "y.md";
    a.gates.close = new Promise((r) => { land2 = r; });
    a.saving.open({ handle: { name: "other.md" }, name: "other.md", savedText: "", modified: 1 });
    a.copies.open(null);
  };
  land1();
  await ticks();
  assert.equal(files.get("y.md").text, "# Y\n\nFirst.\n");
  // Tab B opens y.md and saves its words while tab A's waiting save is between its look at the file and its write.
  const b = tab("y.md");
  b.ed.text = "# Y\n\nFirst. Tab B's words.\n";
  b.saving.save();
  await ticks();
  land2();
  await until(() => !a.script.saving && !b.script.saving);
  assert.equal(files.get("y.md").text, "# Y\n\nSecond.\n", "tab A's waiting save went to the file under its new name");
  assert.deepEqual([b.script.conflict, b.script.savedText], [true, "# Y\n\nFirst.\n"], "tab B's save waited and then found the file changed: it holds no words for saved that were written over");
  // A left script that can't be written keeps its draft under the name its file has now.
  const k = await sharedScript("p.md", "# P\n");
  const c = k.tab();
  let land3;
  c.gates.close = new Promise((r) => { land3 = r; });
  c.ed.text = "# Q\n\nFirst.\n";
  c.saving.save();
  await ticks();
  c.ed.text = "# Q\n\nSecond.\n";
  c.saving.save();
  c.written = async (handle) => {
    k.files.delete("p.md");
    handle.name = "q.md";
    c.script.name = "q.md";
    k.files.set("q.md", { text: "# Q\n\nAnother tab's words.\n", lastModified: 999 }); // saved by another tab right after the rename
    c.saving.open({ handle: { name: "other.md" }, name: "other.md", savedText: "", modified: 1 });
    c.copies.open(null);
  };
  land3();
  await until(() => !c.script.saving);
  assert.equal(k.files.get("q.md").text, "# Q\n\nAnother tab's words.\n");
  assert.deepEqual([c.drafts.get("draft:q.md")?.text, c.drafts.has("draft:p.md")], ["# Q\n\nSecond.\n", false], "the words wait as q.md's unsaved changes");
});

test("saving, two tabs: a Save as never deletes the browser copy with words another tab saved into it, whatever file time the moving tab holds", async () => {
  const { files, disk, tab, moveTo } = await sharedScript("x.md", "# X\n");
  const a = tab(), b = tab();
  a.ed.text = "# X\n\nTab A's words.\n";
  await a.saving.save();
  // Tab B keeps its own version over tab A's ("Save mine"), then leaves the script. Tab A holds the file time of tab
  // B's write, as a tab did that read the time after its own write while another tab's save landed in between.
  b.ed.text = "# X\n\nTab B's words.\n";
  await b.saving.saveMine();
  await until(() => !b.script.saving);
  assert.equal(files.get("x.md").text, "# X\n\nTab B's words.\n");
  a.script.fileModified = files.get("x.md").lastModified;
  await b.copies.open(null);
  a.pick = moveTo("moved.md");
  await a.saving.saveAs();
  await a.moved;
  assert.equal(disk.get("moved.md").text, "# X\n\nTab A's words.\n", "tab A's script is the file now");
  assert.equal(files.get("x.md")?.text, "# X\n\nTab B's words.\n", "tab B's words are still in the browser");
  assert.deepEqual([a.copies.names(), (await a.copies.list()).map((r) => r.name)], [[], ["x.md"]], "as a browser script in the switcher");
  // A copy that holds exactly what the moving tab last wrote goes.
  const one = await sharedScript("y.md", "# Y\n");
  const c = one.tab();
  c.ed.text = "# Y\n\nMore.\n";
  await c.saving.save();
  c.ed.text = "# Y\n\nMore. Not saved yet.\n";
  c.pick = one.moveTo("y-file.md");
  await c.saving.saveAs();
  await c.moved;
  assert.deepEqual([one.files.has("y.md"), one.disk.get("y-file.md").text], [false, "# Y\n\nMore. Not saved yet.\n"]);
});

test("saving, two tabs: two listings at once of a left-behind copy with newer words both show it, once, and neither deletes it", async () => {
  const files = new Map([["x.md", { text: "at the move", lastModified: 100 }], ["other.md", { text: "a script", lastModified: 100 }]]);
  const { tab, write } = await tabs(files);
  const a = tab(), b = tab();
  b.open("x.md");
  await a.afterMove("x.md", "at the move");
  await b.saving("x.md", write("x.md", "tab B's words", 200));
  await b.open(null);
  assert.deepEqual(a.names(), ["x.md"]);
  // Both tabs list the scripts at the same moment: both walks skip the kept name; one cleanup frees it.
  const [first, second] = await Promise.all([a.list(), b.list()]);
  assert.deepEqual([first.map((r) => r.name).sort(), second.map((r) => r.name).sort()], [["other.md", "x.md"], ["other.md", "x.md"]], "the copy is a row of both listings");
  assert.deepEqual([files.get("x.md")?.text, a.names()], ["tab B's words", []]);
  // A name another cleanup freed for a new script while this listing walked: the new script is a row too.
  const store = new Map([["movedCopies", ["n.md"]], ["movedCopyPrints", { "n.md": await fingerprint("the copy that moved") }]]);
  const script = (name, at) => ({ kind: "file", name, getFile: async () => ({ lastModified: at, text: async () => "a new script" }) });
  const dir = {
    // The walk skips n.md by its kept name; before it reaches the next file, another tab's cleanup has freed the name.
    async *values() { yield script("n.md", 7); store.set("movedCopies", []); store.set("movedCopyPrints", {}); yield script("z.md", 8); },
    async getFileHandle(name) { return script(name, 7); },
    async removeEntry() { throw new Error("nothing is deleted here"); },
  };
  const c = createLeftCopies({ store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, dir: async () => dir, locks: tabLocks() });
  assert.deepEqual((await c.list()).map((r) => [r.name, r.at]), [["z.md", 8], ["n.md", 7]]);
});

test("saving, two tabs: a new script and a renamed one never land on a name another tab is taking at the same moment", async () => {
  const files = new Map();
  const { tab, dir } = await tabs(files);
  dir.getFileHandle = ((plain) => async (name, o) => {
    if (!files.has(name) && o?.create) { await settle(); files.set(name, { text: "", lastModified: 1 }); } // creating takes a moment
    return plain(name);
  })(dir.getFileHandle);
  const put = async (handle, text) => { files.set(handle.name, { text, lastModified: 2 }); return 2; };
  const a = tab(put), b = tab(put);
  // Both tabs make a script under the same free name at once: one is made, the other tab is told.
  const made = await Promise.allSettled([a.create("new.md", "tab A's new script"), b.create("new.md", "tab B's new script")]);
  assert.deepEqual(made.map((m) => m.status), ["fulfilled", "rejected"]);
  assert.match(made[1].reason.message, /new\.md is in the browser already/);
  assert.equal(made[1].reason.taken, true, "marked, so the maker goes on under another name (underFreeName)");
  assert.deepEqual([made[0].value.handle.name, made[0].value.modified, files.get("new.md").text], ["new.md", 2, "tab A's new script"]);
  // A script takes its title's name only when no file has it; a name another tab is writing right now waits for the next save.
  files.set("old.md", { text: "renamed", lastModified: 3 });
  const moved = [];
  const handle = { name: "old.md", async move(to) { moved.push(to); files.set(to, files.get("old.md")); files.delete("old.md"); } };
  assert.equal(await a.rename(handle, "new.md"), false, "never onto another script");
  let end;
  const writing = b.saving("free.md", () => new Promise((r) => { end = r; }));
  await ticks(5);
  assert.equal(await a.rename(handle, "free.md"), false, "not while another tab writes under that name");
  end();
  await writing;
  assert.equal(await a.rename(handle, "free.md"), true);
  assert.deepEqual([moved, files.has("old.md"), files.get("free.md").text, files.get("new.md").text], [["free.md"], false, "renamed", "tab A's new script"]);
});

test("saving, two tabs: a new script left as it came is deleted only while it still holds those words and no other tab has it open or saves into it", async () => {
  const files = new Map([["untitled.md", { text: "# Untitled script\n", lastModified: 1 }], ["typed.md", { text: "# Untitled script\n\nTab B typed here.\n", lastModified: 2 }], ["plain.md", { text: "# Untitled script\n", lastModified: 3 }]]);
  const { tab } = await tabs(files);
  const a = tab(), b = tab();
  b.open("untitled.md");
  assert.equal(await a.discard("untitled.md", "# Untitled script\n"), false, "another tab has it open");
  assert.equal(await a.discard("typed.md", "# Untitled script\n"), false, "another tab saved words into it");
  assert.deepEqual([files.has("untitled.md"), files.has("typed.md")], [true, true]);
  assert.equal(await a.discard("plain.md", "# Untitled script\n"), true);
  assert.equal(await a.discard("plain.md", "# Untitled script\n"), true, "gone already is gone");
  assert.equal(files.has("plain.md"), false);
  await b.open(null);
  assert.equal(await a.discard("untitled.md", "# Untitled script\n"), true, "once the other tab left it");
});

test("saving: app.js makes, renames and discards browser scripts only through the locked steps", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /handle\.move\(|getFileHandle\([^)]*create: true/, "no new or renamed browser script outside copies.create and copies.rename");
  assert.match(app, /copies\.create\(name, text, options\)/);
  assert.match(app, /copies\.rename\(handle, name\)/);
  assert.match(app, /copies\.discard\(/);
  assert.match(app, /copies\.afterMove\(was\.name, words, was\)/);
});

test("saving: a save the Studio helper refuses asks the person which version to keep, and Save mine then writes", async () => {
  const { files, script, ed, saving, events, ports } = setup();
  const write = ports.files.write;
  let refuse = true;
  ports.files.write = async (...args) => { if (refuse) throw Object.assign(new Error("changed"), { status: 409 }); return write(...args); };
  ed.text = "# A\n\nMine.\n";
  await saving.save({ auto: true });
  assert.equal(script.conflict, true);
  assert.equal(script.saveError, "");
  assert.ok(events.some((e) => e[0] === "conflict"));
  assert.deepEqual(files.log, []);
  refuse = false;
  await saving.saveMine();
  assert.equal(script.conflict, false);
  assert.deepEqual(files.log, [["a.md", ed.text]]);
});

test("saving: a refused save of a script the person already left keeps its words as a draft and does not touch the open one", async () => {
  const { files, script, ed, saving, events, ports, open, store } = setup();
  const left = script.handle;
  let refuse;
  ports.files.write = () => new Promise((done, fail) => { refuse = () => fail(Object.assign(new Error("changed"), { status: 409 })); });
  ed.text = "# A\n\nMine.\n";
  const save = saving.save({ auto: true });
  await until(() => refuse);
  open(null, "# B\n");
  refuse();
  await save;
  assert.equal(store.get(`draft:${left.name}`).text, "# A\n\nMine.\n");
  assert.notEqual(script.conflict, true);
  assert.equal(events.some((e) => e[0] === "conflict"), false);
  assert.deepEqual(files.log, []);
});

/* ---------- TOOLS-655: saving never blocks or drops your text ---------- */

test("saving: a script opened, changed and left while another one gets its browser file still reaches its own file (SCRIPT-EDITOR-9)", async () => {
  const s = setup({ handle: null });
  const make = s.ports.browser.create, b = { name: "b.md" }, c = { name: "c.md" };
  let go;
  s.files.outside("b.md", "# B\n");
  s.files.outside("c.md", "# C\n");
  s.ports.browser.create = async (...a) => { await new Promise((r) => { go = r; }); return make(...a); };
  s.open(null, "# A\n");
  s.ed.text = "# A\n\nNew.\n";
  const run = s.saving.save();
  await until(() => go);
  s.open(b, "# B\n");
  s.ed.text = "# B\n\nTyped.\n";
  s.saving.save();
  s.open(c, "# C\n");
  go();
  await run;
  await until(() => !s.script.saving);
  assert.equal(s.files.disk.get("from-title.md").text, "# A\n\nNew.\n");
  assert.equal(s.files.disk.get("b.md").text, "# B\n\nTyped.\n");
  assert.equal(s.files.disk.get("c.md").text, "# C\n");
  assert.equal(s.script.handle, c);
});

test("saving: a save asked for twice while the script gets its browser file is not made again as another file", async () => {
  const s = setup({ handle: null }), made = [];
  const make = s.ports.browser.create;
  let go;
  s.ports.browser.create = async (...a) => { made.push(a[0]); await new Promise((r) => { go = r; }); return make(...a); };
  s.open(null, "# A\n");
  s.ed.text = "# A\n\nNew.\n";
  const run = s.saving.save();
  await until(() => go);
  s.saving.save();
  go();
  await run;
  await until(() => !s.script.saving);
  assert.deepEqual(made, ["from-title.md"]);
});

test("saving: a first save whose name another tab just took goes on under the next free name (TOOLS-657)", async () => {
  const s = setup({ handle: null }), make = s.ports.browser.create, names = ["a.md", "a-2.md"];
  s.ports.browser.name = async () => names[0];
  s.ports.browser.create = async (name, text) => {
    if (name === "a.md") { names.shift(); throw Object.assign(new Error("a.md is in the browser already."), { taken: true }); }
    return make(name, text);
  };
  s.open(null, "# A\n");
  s.ed.text = "# A\n\nNew.\n";
  await s.saving.save();
  assert.deepEqual([s.script.handle?.name, s.script.saveError], ["a-2.md", ""]);
  // No other name to be had: "Not saved", and never an endless try.
  s.open(null, "# B\n");
  s.ed.text = "# B\n\nNew.\n";
  s.ports.browser.name = async () => "a.md";
  s.ports.browser.create = async () => { throw Object.assign(new Error("a.md is in the browser already."), { taken: true }); };
  await s.saving.save();
  assert.deepEqual([s.script.handle, s.script.saveError], [null, "a.md is in the browser already."]);
});

test("app: Export's Markdown file can't be chosen while a save runs, and says why (SCRIPT-EDITOR-10)", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), page = new Map();
  const $ = (sel) => page.get(sel) ?? page.set(sel, { dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute() {} }).get(sel);
  const at = app.indexOf("\nfunction renderSaveState(") + 1, state = { handle: { name: "a.md" }, inBrowser: true, saving: false, autoSaving: false }, missed = new Map();
  const render = new Function("$", "state", "isDirty", "prompterMissed", "scriptKey", `${app.slice(at, app.indexOf("\n}\n", at) + 2)}; return renderSaveState;`)($, state, () => true, missed, () => "helper:v:script");
  for (const saving of [true, false]) {
    Object.assign(state, { saving, autoSaving: saving });
    render();
    assert.equal($("#saveAsAction").attrs["aria-disabled"], String(saving));
    assert.equal($("#saveAsNote").textContent, saving ? "· Saving…" : "(.md)");
  }
  // A Studio script that is saved, but whose prompter file is not (TOOLS-657).
  missed.set("helper:v:script", "1");
  render();
  assert.deepEqual([$("#saveState").textContent, $("#saveState").title], ["Not saved", "The prompter file could not be saved."]);
  missed.clear();
  render();
  assert.equal($("#saveState").textContent, "");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="saveAsAction"[^\n]*Markdown file <span id="saveAsNote">\(\.md\)</);
  assert.match(app, /if \(!b \|\| b\.getAttribute\("aria-disabled"\) === "true"\) return;/, "a click then does nothing but leave the menu open");
});

/* ---------- TOOLS-656: two tabs never overwrite each other ---------- */

// The browser's locks, one manager for all tabs. `tab()`: a tab's view of them, with `query` as the browser gives it.
function webLocks() {
  const queue = tabLocks(), all = [];
  let tabs = 0;
  return () => {
    const clientId = `client-${++tabs}`;
    return {
      request(name, options, fn) {
        if (typeof options === "function") { fn = options; options = {}; }
        const lock = { name, mode: options.mode ?? "exclusive", clientId, held: false };
        all.push(lock);
        return queue.request(name, options, (got) => { lock.held = !!got; return fn(got); }).finally(() => all.splice(all.indexOf(lock), 1));
      },
      query: async () => ({ held: all.filter((l) => l.held), pending: all.filter((l) => !l.held) }),
    };
  };
}

// The lock app.js takes for a write into a file on the computer, as it stands there.
function appFileHeld(locks, wait) {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const manager = /^const fileIdLocks = .*;$/m.exec(app)[0];
  const hold = app.slice(app.indexOf("const fileHeld ="), app.indexOf("const listHeld ="));
  return new Function("alone", "withDiskLock", "navigator", "tabLocks", "isHelperHandle", "helperKeyOf",
    manager + "\n" + hold + "\nreturn fileHeld;")(
    alone, (l, handle, fn) => withDiskLock(l, handle, fn, wait), { locks }, tabLocks, isHelperHandle, helperKeyOf);
}

// Tabs with one file on the computer open, each through a handle of its own and with script keys of its own over one
// store, as in the browser. `unread`: this tab can't read the ids, so it knows the file by its name only.
// `gate`: a tab's write waits for it, after its look at the file.
function sharedFile(text) {
  const world = { text, modified: 1, locks: webLocks(), writes: [], ids: new Map(), made: 0 };
  world.tab = async ({ wait, unread = false, tab, drafts } = {}) => {
    const s = setup({ handle: null }), handle = { name: "a.md", path: "disk/a.md" }, locks = world.locks();
    const t = { s, handle, gate: null, ask: null };
    Object.assign(s.ports.files, {
      file: async () => ({ lastModified: world.modified, text: async () => world.text }),
      write: async (h, words) => { await t.gate; world.writes.push(words); world.text = words; return ++world.modified; },
      permitted: async () => { await t.ask; return true; },
      heldFile: appFileHeld(locks, wait),
    });
    const keys = createScriptKeys({
      store: { get: async (k) => { if (unread) throw new Error("read failed"); return world.ids.get(k); }, put: async (k, v) => { world.ids.set(k, v); } },
      sameFile: async (x, y) => x.path === y.path, lock: (fn) => locks.request("ids", fn), newId: () => `id${++world.made}`, handOver: async () => null,
    });
    t.key = await keys.forFile(handle);
    t.scriptKey = () => keys.keyOf(s.script.handle, s.script.name);
    t.saving = createSaving({ ...s.ports, tab, drafts: drafts ?? s.ports.drafts, keys: { of: keys.keyOf, adopt: keys.adopt } });
    t.saving.open({ handle, name: "a.md", savedText: world.text, modified: world.modified });
    s.ed.text = world.text;
    return t;
  };
  return world;
}

// Both tabs can open the same disk file. A later tab can recover either tab's draft.
function diskTabs() {
  const world = sharedFile("original"), drafts = new Map();
  let next = 0;
  const storage = {
    get: k => structuredClone(drafts.get(k)),
    set(k, value) { drafts.set(k, structuredClone(value)); return true; },
    del: k => drafts.delete(k), keys: prefix => [...drafts.keys()].filter(k => k.startsWith(prefix)),
  };
  const tab = async (locks) => {
    const t = await world.tab({ tab: String(++next), drafts: storage }), { s } = t;
    s.ports.files.heldFile = appFileHeld(locks);
    // The app persists the current text on completion, including edits made while waiting.
    const persist = new Function("state", "saving", "scriptKey", "draftNow",
      "let draftTimer; " + functionSource("persistDraft") + "\nreturn persistDraft;")(
      s.script, t.saving, t.scriptKey, () => s.ports.editor.dirty() ? { text: s.ed.text, at: s.time.t, asks: [] } : null);
    s.script.doc = s.ed.doc;
    s.ports.on.done = persist;
    return t;
  };
  return { world, tab };
}

for (const [kind, locks] of [
  ["missing", undefined],
  ["rejected", { request: async () => { throw Error("unavailable"); } }],
  ["throwing", { request() { throw Error("unavailable"); } }],
  ["not granted", { request: async (name, options, fn) => fn(null) }],
  ["shared instead of exclusive", { request: async (name, options, fn) => fn({ name, mode: "shared" }) }],
]) {
  test("disk writes: two tabs keep both edits when the lock is " + kind, async () => {
    const { world, tab } = diskTabs();
    const a = await tab(locks), b = await tab(locks);
    const reads = Promise.withResolvers(), first = Promise.withResolvers(), second = Promise.withResolvers();
    for (const t of [a, b]) {
      t.s.ports.files.file = async () => {
        const snapshot = world.text;
        await reads.promise;
        return { lastModified: 1, text: async () => snapshot };
      };
    }
    a.gate = first.promise;
    b.gate = second.promise;
    a.s.ed.text = "first tab";
    b.s.ed.text = "second tab";
    a.saving.schedule();
    a.s.time.run(AUTOSAVE_MS);
    const click = b.saving.save();
    await settle();
    reads.resolve();
    await settle();
    first.resolve();
    await a.saving.idle();
    second.resolve();
    await click;
    assert.deepEqual(world.writes, []);
    assert.equal(world.text, "original");
    for (const t of [a, b]) {
      assert.ok(t.s.script.saveError);
      assert.equal(t.s.script.savedText, "original");
      assert.equal(t.saving.drafts.get(t.key).text, t.s.ed.text);
      assert.equal(t.s.time.timers.size, 0);
    }
    const reopened = await tab(world.locks());
    const copies = reopened.saving.drafts.all(reopened.key);
    assert.deepEqual(copies.map(c => c.draft.text).sort(), ["first tab", "second tab"]);
    const offered = reopened.saving.drafts.offer(reopened.key, world.text);
    reopened.saving.drafts.restore(offered);
    reopened.s.ed.text = offered.draft.text;
    await reopened.saving.save();
    assert.equal(world.text, offered.draft.text);
    assert.equal(reopened.saving.drafts.offer(reopened.key, world.text).draft.text,
      world.text === "first tab" ? "second tab" : "first tab");
  });
}

test("disk writes: leaving during a delayed lock request keeps the old draft and the new script separate", async () => {
  const { world, tab } = diskTabs(), gate = Promise.withResolvers();
  let grant;
  const a = await tab({ request(name, options, fn) { grant = fn; return gate.promise; } });
  a.s.ed.text = "before switching";
  a.saving.flush();
  await until(() => grant);
  a.saving.open({ handle: { name: "next.md" }, name: "next.md", savedText: "next", modified: 2 });
  a.s.ed.text = "next";
  gate.reject(Error("unavailable"));
  await a.saving.idle();
  await grant({ name: "script-editor:write-file:a.md", mode: "exclusive" });
  assert.deepEqual(world.writes, []);
  assert.equal(a.s.script.saveError, "");
  assert.equal(a.s.script.savedText, "next");
  assert.equal(a.saving.drafts.offer(a.key, world.text).draft.text, "before switching");
});

test("disk writes: saveLeft and Save as keep unsaved text when the browser cannot lock the file", async () => {
  const { world, tab } = diskTabs(), a = await tab(undefined);
  const { s, saving, handle, key } = a;
  s.ed.text = "leaving";
  s.ports.files.pickSave = async () => handle;
  await saving.saveAs();
  assert.ok(s.script.saveError);
  assert.equal(saving.drafts.get(key).text, "leaving");
  saving.open({ handle: null, name: "other", savedText: "other", modified: 0 });
  const result = await saving.saveLeft({ handle, name: handle.name, browser: false, text: "later reply", savedText: "original" });
  assert.equal(result, null);
  assert.deepEqual(world.writes, []);
  assert.equal(saving.drafts.get(key).text, "later reply");
  assert.equal(s.script.saveError, "");
});

test("disk writes: retry checks the file again before saving the latest edit", async () => {
  const { world, tab } = diskTabs();
  const gate = Promise.withResolvers(), a = await tab({ request: () => gate.promise });
  const b = await tab(world.locks());
  a.s.ed.text = "earlier";
  const pending = a.saving.save({ auto: true });
  await settle();
  a.s.ed.text = "latest";
  b.s.ed.text = "saved elsewhere";
  await b.saving.save();
  gate.reject(Error("unavailable"));
  await pending;
  assert.equal(a.saving.drafts.get(a.key).text, "latest");
  a.s.ports.files.heldFile = appFileHeld(world.locks());
  await a.saving.save();
  assert.ok(a.s.script.conflict);
  assert.deepEqual(world.writes, ["saved elsewhere"]);
  await a.saving.saveMine();
  assert.deepEqual(world.writes, ["saved elsewhere", "latest"]);
  assert.equal(a.saving.drafts.get(a.key), undefined);
});

test("disk writes: a slow read and its write share one exclusive lock", async () => {
  const { world, tab } = diskTabs(), locks = world.locks();
  const a = await tab(locks), b = await tab(world.locks());
  const reading = Promise.withResolvers(), writing = Promise.withResolvers();
  let reads = 0, writingStarted = false;
  const file = a.s.ports.files.file, write = a.s.ports.files.write;
  a.s.ports.files.file = async () => { reads++; await reading.promise; return file(); };
  a.s.ports.files.write = (...args) => { writingStarted = true; return write(...args); };
  b.s.ports.files.file = () => { reads++; return file(); };
  a.gate = writing.promise;
  a.s.ed.text = "first";
  b.s.ed.text = "second";
  const first = a.saving.save();
  await until(() => reads === 1);
  const second = b.saving.save();
  await settle();
  assert.equal((await locks.query()).pending.length, 1);
  reading.resolve();
  await until(() => writingStarted);
  assert.equal(reads, 1);
  writing.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(world.writes, ["first"]);
  assert.ok(b.s.script.conflict);
  assert.equal(b.saving.drafts.get(b.key).text, "second");
});

test("a Studio save still reaches the helper without Web Locks", async () => {
  const helper = { helper: true, videoId: "demo" };
  for (const locks of [undefined, { request: async () => { throw Error("unavailable"); } }]) {
    assert.equal(await appFileHeld(locks)(helper, () => "checked"), "checked");
  }
});

test("saving, two tabs: a file on the computer saved in both at once keeps the first tab's words, and the second is asked (TOOLS-656)", async () => {
  const world = sharedFile("# A\n"), a = await world.tab(), b = await world.tab();
  let landA, landB;
  a.gate = new Promise((r) => { landA = r; });
  b.gate = new Promise((r) => { landB = r; });
  a.s.ed.text = "# A\n\nTab A's words.\n";
  b.s.ed.text = "# A\n\nTab B's words.\n";
  a.saving.save();
  b.saving.save();
  await ticks();
  landA();
  await ticks();
  landB();
  await until(() => !a.s.script.saving && !b.s.script.saving);
  assert.deepEqual([world.text, world.writes.length], ["# A\n\nTab A's words.\n", 1], "tab B looked again after tab A's write");
  assert.deepEqual([a.s.script.conflict, a.s.script.savedText], [false, world.text]);
  assert.deepEqual([b.s.script.conflict, b.s.script.savedText, b.s.events.some((e) => e[0] === "conflict")], [true, "# A\n", true]);
  await b.saving.saveMine();
  assert.equal(world.text, "# A\n\nTab B's words.\n", "Save mine is the person's choice");
});

test("saving, two tabs: Save as and the save of a script just left never land between another tab's look at the file and its write (TOOLS-656)", async () => {
  for (const how of ["saveAs", "saveLeft"]) {
    const world = sharedFile("# A\n"), a = await world.tab(), b = await world.tab();
    let landA;
    a.gate = new Promise((r) => { landA = r; });
    a.s.ed.text = "# A\n\nTab A's words.\n";
    a.saving.save();
    await ticks();
    const text = "# A\n\nTab B's words.\n";
    b.s.ed.text = text;
    b.s.ports.files.pickSave = async () => b.handle;
    const run = how === "saveAs" ? b.saving.saveAs() : b.saving.saveLeft({ handle: b.handle, name: "a.md", text, savedText: "# A\n", browser: false });
    await ticks();
    assert.deepEqual(world.writes, [], `${how} waits for tab A's save`);
    landA();
    await run;
    await until(() => !a.s.script.saving);
    if (how === "saveAs") assert.deepEqual([world.writes, world.text], [["# A\n\nTab A's words.\n", text], text], "then replaces the file, as the person chose");
    else assert.deepEqual([world.text, b.s.store.get(`draft:${b.key}`)?.text], ["# A\n\nTab A's words.\n", text], "then finds other words, and keeps its own as a draft");
  }
});

test("saving, two tabs: a tab that can't read a file's id still waits for the other tab's write, for each way to write the file (TOOLS-656)", async () => {
  for (const how of ["save", "saveAs", "saveLeft", "B-roll"]) {
    const world = sharedFile("# A\n"), a = await world.tab(), b = await world.tab({ unread: true });
    assert.deepEqual([a.key, b.key], ["file:id1", "a.md"], "the tabs know the file by different keys");
    let landA, inB = false;
    a.gate = new Promise((r) => { landA = r; });
    a.s.ed.text = "# A\n\nTab A's words.\n";
    a.saving.save();
    await ticks();
    const text = b.s.ed.text = "# A\n\nTab B's words.\n";
    b.s.ports.files.pickSave = async () => b.handle;
    const run = { save: () => b.saving.save(), saveAs: () => b.saving.saveAs(), saveLeft: () => b.saving.saveLeft({ handle: b.handle, name: "a.md", text, savedText: "# A\n", browser: false }),
      "B-roll": () => b.s.ports.files.heldFile(b.handle, async () => { inB = true; }) }[how]();
    await ticks();
    assert.deepEqual([world.writes, inB], [[], false], `${how} waits for tab A's save`);
    landA();
    await run;
    await until(() => !a.s.script.saving && !b.s.script.saving);
    if (how === "save") assert.deepEqual([world.text, b.s.script.conflict], ["# A\n\nTab A's words.\n", true]);
  }
});

test("saving, two tabs: neither a tab whose write hangs nor one waiting for permission blocks the other for good (TOOLS-656)", async () => {
  const world = sharedFile("# A\n"), a = await world.tab(), b = await world.tab({ wait: 20 });
  // Tab A's browser still asks for permission: tab B saves meanwhile.
  let answer, land;
  a.ask = new Promise((r) => { answer = r; });
  a.s.ed.text = "# A\n\nTab A's words.\n";
  a.saving.save();
  await ticks();
  b.s.ed.text = "# A\n\nOne.\n";
  await b.saving.save();
  assert.equal(world.text, "# A\n\nOne.\n");
  answer();
  await until(() => a.s.script.conflict);
  // Tab A's write hangs: tab B's save ends as not saved, with its words still there, and works once the file is free.
  a.gate = new Promise((r) => { land = r; });
  a.saving.saveMine();
  await ticks();
  b.s.ed.text = "# A\n\nTwo.\n";
  await b.saving.save();
  assert.deepEqual([b.s.script.saving, b.s.script.saveError, world.text], [false, "Another tab is still saving this. Try again.", "# A\n\nOne.\n"]);
  land();
  await until(() => !a.s.script.saving);
  await b.saving.save();
  assert.deepEqual([b.s.script.conflict, b.s.script.saveError], [true, ""], "it now sees tab A's words and asks");
});

test("alone: the step runs once, also where the lock can't be asked for, and never after it gave up waiting (TOOLS-656)", async () => {
  let ran = 0;
  assert.equal(await alone({ request: async () => { throw new Error("no locks here"); } }, "x", async () => { ran++; return "done"; }), "done");
  await assert.rejects(alone(tabLocks(), "x", async () => { ran++; throw new Error("the write failed"); }), /the write failed/);
  assert.equal(ran, 2);
  const locks = tabLocks();
  let free;
  locks.request("x", () => new Promise((r) => { free = r; }));
  await assert.rejects(alone(locks, "x", async () => { ran++; }, 5), /Another tab is still saving/);
  free();
  await ticks(3);
  assert.equal(ran, 2, "a lock that comes too late runs nothing");
  assert.equal(await alone(locks, "x", async () => "free again"), "free again");
  // Giving up is told apart from a step that failed, and takes the request back: none piles up behind a tab that hangs.
  let signal;
  const hangs = { request: (name, o) => { signal = o.signal; return new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))); } };
  await assert.rejects(alone(hangs, "x", async () => { ran++; }, 5), (e) => e.late === true);
  assert.deepEqual([signal.aborted, ran], [true, 2]);
});

// Tabs with one scripts folder in the browser and the browser's own locks.
async function lockedTabs(files) {
  const { dir } = await tabs(files), locks = webLocks();
  const store = { get: () => null, set() {} };
  // This fixture isolates the lock lifetime. The recovery tests exercise the real move.
  const hold = async (chosen, verify) => {
    await verify();
    await dir.moveToHolding(chosen.name);
    return true;
  };
  dir.moveToHolding = async name => files.delete(name);
  return { dir, tab: (own = locks(), wait) => createLeftCopies({ store, dir: async () => dir, locks: own, wait, hold }) };
}

test("saving, two tabs: a tab suspended halfway a save or a delete of a browser script does not block the other tab's save for good (TOOLS-656)", { timeout: 5000 }, async () => {
  const files = new Map([["x.md", { text: "# X\n", lastModified: 1 }]]);
  const { tab, dir } = await lockedTabs(files), a = tab(), b = tab(undefined, 20);
  const s = setup({ handle: null });
  Object.assign(s.ports.files, { held: b.saving, file: async () => ({ lastModified: 1, text: async () => files.get("x.md").text }), write: async (h, text) => { files.set("x.md", { text, lastModified: 2 }); return 2; } });
  const saving = createSaving(s.ports);
  saving.open({ handle: { name: "x.md" }, name: "x.md", browser: true, savedText: "# X\n", modified: 1 });
  s.ed.text = "# X\n\nMore.\n";
  let wake, asleep;
  dir.moveToHolding = () => asleep;
  for (const hangs of [() => a.saving("x.md", () => asleep), (selected) => a.remove(selected)]) {
    asleep = new Promise((r) => { wake = r; });
    const other = hangs(await a.prepareRemoval((await a.list())[0]));
    await ticks();
    await saving.save();
    assert.deepEqual([s.script.saving, s.script.saveError, files.get("x.md").text], [false, "Another tab is still saving this. Try again.", "# X\n"]);
    wake();
    await other;
    await saving.save();
    assert.deepEqual([s.script.saveError, files.get("x.md").text], ["", s.ed.text], "the next save goes through");
    files.set("x.md", { text: "# X\n", lastModified: 3 });
    saving.open({ handle: { name: "x.md" }, name: "x.md", browser: true, savedText: "# X\n", modified: 3 });
  }
});

test("saving, two tabs: a script kept aside is held too, next to the open one, until it is let go (TOOLS-656)", async () => {
  const files = new Map([["x.md", { text: "# X\n", lastModified: 1 }]]);
  const { tab } = await lockedTabs(files), a = tab(), b = tab();
  const chosen = await b.prepareRemoval((await b.list())[0]);
  a.open(["open.md", "x.md"]);
  await ticks(3);
  assert.deepEqual([await b.elsewhere("x.md"), await b.elsewhere("open.md"), await b.remove(chosen)], [true, true, false]);
  a.open(["x.md"]);
  await ticks(3);
  assert.deepEqual([await b.elsewhere("x.md"), await b.elsewhere("open.md")], [true, false]);
  await a.open([]);
  assert.equal(await b.remove(chosen), true);
});

test("saving, two tabs: a script keeps its name while another tab has it open, and its own hold and save never stop it (TOOLS-656)", async () => {
  const files = new Map([["old.md", { text: "# New\n", lastModified: 1 }]]);
  const { tab } = await lockedTabs(files), a = tab(), b = tab();
  const handle = { name: "old.md", async move(to) { files.set(to, files.get("old.md")); files.delete("old.md"); handle.name = to; } };
  a.open("old.md");
  b.open("old.md");
  await ticks(3);
  // As app.js does it: the rename comes inside the save's own hold.
  assert.equal(await a.saving("old.md", () => a.rename(handle, "new.md")), false, "tab B saves into it by its old name");
  assert.deepEqual([...files.keys()], ["old.md"]);
  await b.open(null);
  assert.equal(await a.saving("old.md", () => a.rename(handle, "new.md")), true);
  assert.deepEqual([...files.keys()], ["new.md"]);
});

test("saving, two tabs: a script open in another tab, or being saved there, is not deleted (TOOLS-656)", async () => {
  const files = new Map([["x.md", { text: "# X\n", lastModified: 1 }]]);
  const { tab, dir } = await lockedTabs(files), a = tab(), b = tab();
  const chosen = await a.prepareRemoval((await a.list())[0]);
  b.open("x.md");
  await ticks(3);
  assert.deepEqual([await a.elsewhere("x.md"), await b.elsewhere("x.md")], [true, false], "a tab's own hold is not another tab's");
  assert.equal(await a.remove(chosen), false);
  let end;
  await b.open(null);
  const saved = b.saving("x.md", () => new Promise((r) => { end = r; }));
  await ticks(3);
  assert.equal(await a.remove(chosen), false);
  end();
  await saved;
  assert.equal(files.has("x.md"), true);
  assert.deepEqual([await a.elsewhere("x.md"), await a.remove(chosen), files.has("x.md")], [false, true, false]);
  await assert.rejects(a.remove(chosen), { name: "NotFoundError" });
  // Without Web Locks a tab knows of no other one, as before; where the locks can't be looked at, one may have it.
  assert.equal(await createLeftCopies({ store: {}, dir: async () => dir }).elsewhere("x.md"), false);
  assert.equal(await tab({ ...tabLocks(), query: async () => { throw new Error("no"); } }).elsewhere("x.md"), true);
});

test("saving, two tabs: a script whose file is gone keeps its words, is never made again by itself, and is saved as a copy when asked (TOOLS-656)", async () => {
  const files = new Map([["x.md", { text: "# X\n", lastModified: 1 }]]), events = [], made = [];
  const s = setup({ handle: null });
  // The same ports as the app's: the browser's folder, where another tab renamed or deleted the script.
  s.ports.files.file = async (h) => { if (!files.has(h.name)) throw notFound(); return { lastModified: 1, text: async () => files.get(h.name).text }; };
  s.ports.files.write = async (h, text) => { if (!files.has(h.name)) throw notFound(); files.set(h.name, { text, lastModified: 2 }); return 2; };
  s.ports.browser = { name: async (from) => { assert.equal(from, "x.md"); return "x-2.md"; }, create: async (name, text) => { made.push(name); files.set(name, { text, lastModified: 3 }); return { handle: { name }, modified: 3 }; } };
  s.ports.on.gone = () => events.push("gone");
  const saving = createSaving(s.ports);
  saving.open({ handle: { name: "x.md" }, name: "x.md", browser: true, savedText: "# X\n", modified: 1 });
  s.ed.text = "# X\n\nTyped after the delete.\n";
  files.delete("x.md");
  await saving.save({ auto: true });
  await saving.save({ auto: true });
  assert.deepEqual([s.script.gone, s.script.saveError, events], [true, "x.md is gone: it was renamed or deleted elsewhere.", ["gone"]], "offered once");
  assert.deepEqual([[...files.keys()], s.ed.text], [[], "# X\n\nTyped after the delete.\n"], "not made again");
  await Promise.all([saving.saveCopy(), saving.saveCopy()]);
  assert.deepEqual([made, files.get("x-2.md").text], [["x-2.md"], s.ed.text], "one copy, under a free name");
  assert.deepEqual([s.script.name, s.script.gone, s.script.inBrowser, s.script.savedText], ["x-2.md", false, true, s.ed.text]);
  assert.ok(s.events.some((e) => e[0] === "renamed" && e[1] === "x.md" && e[2] === "x-2.md"), "its B-roll and draft go along");
  // A file on the computer: the person picks where the copy goes. One that comes back is saved into as before.
  const d = setup();
  d.ports.on.gone = () => d.events.push("gone");
  const kept = d.files.disk.get("a.md");
  d.ports.files.file = async (h) => { if (!d.files.disk.has(h.name)) throw notFound(); const f = d.files.disk.get(h.name); return { lastModified: 1, text: async () => f.text }; };
  d.files.disk.delete("a.md");
  d.ed.text = "# A\n\nMore.\n";
  await d.saving.save();
  assert.equal(d.script.gone, true);
  d.files.disk.set("a.md", kept);
  await d.saving.save();
  assert.deepEqual([d.script.gone, d.files.disk.get("a.md").text], [false, d.ed.text]);
  d.files.disk.delete("a.md");
  d.ed.text += "Again.\n";
  await d.saving.save();
  d.ports.files.pickSave = async () => ({ name: "copy.md" });
  await d.saving.saveCopy();
  assert.deepEqual([d.files.disk.get("copy.md").text, d.files.disk.has("a.md"), d.script.gone], [d.ed.text, false, false]);
});

test("saving: when a script's B-roll list can't go along, Save as and the first save change nothing but the copy they made (TOOLS-656)", async () => {
  const s = setup({ text: "# A\n", handle: { name: "a.md" } }), late = async () => { throw new Error("Another tab is still saving this. Try again."); };
  s.script.inBrowser = true;
  s.store.set("draft:a.md", { text: "x", at: 1, asks: [] });
  s.files.port.pickSave = async () => ({ name: "picked.md" });
  s.ports.on.renamed = late;
  await s.saving.saveAs();
  assert.deepEqual([s.script.name, s.script.handle.name, s.script.inBrowser, s.script.saveError, s.script.saving], ["a.md", "a.md", true, "Another tab is still saving this. Try again.", false]);
  assert.ok(s.store.has("draft:a.md"), "its draft stays");
  assert.ok(!s.events.some((e) => e[0] === "placed"), "and so does its copy in the browser");
  assert.equal(s.files.disk.get("picked.md").text, "# A\n");
  // Another script opened while the list moved: the open one keeps its own record.
  s.ports.on.renamed = async (from, to, { place }) => { s.open({ name: "a.md" }, "# Other\n"); return place(); };
  await s.saving.saveAs();
  assert.deepEqual([s.script.name, s.script.savedText], ["a.md", "# Other\n"]);
  // The first save into the browser takes the script it made away again.
  const f = setup({ handle: null }), gone = [];
  f.open(null, "# From title\n");
  f.ports.on.renamed = late;
  f.ports.browser.discard = async (name, text) => gone.push([name, text]);
  await f.saving.save();
  assert.deepEqual([f.script.name, f.script.handle, f.script.saveError, gone], ["demo.md", null, "Another tab is still saving this. Try again.", [["from-title.md", "# From title\n"]]]);
});
