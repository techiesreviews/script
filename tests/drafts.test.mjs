// TOOLS-654: unsaved words always come back. The editor's own opening, drafting and Restore/Discard steps (read from
// public/app.js) run here with the real saving, document and Studio helper modules, in tabs that share one local
// storage and one set of files. A tab can be closed, or crash (nothing runs on the way out).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as Doc from "../public/doc.js";
import * as Changes from "../public/changes.js";
import { createSaving } from "../public/saving.js";
import { createStudioHelper, isHelperHandle, helperKeyOf } from "../public/studio-helper.js";

const APP = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// A function or one-line const as app.js has it; "" when app.js has none of that name.
function source(name) {
  const fn = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(APP)?.index;
  if (fn !== undefined) return APP.slice(fn, APP.indexOf("\n}", fn) + 2);
  return new RegExp(`^const ${name} = .*;`, "m").exec(APP)?.[0].replace("const", "var") ?? "";
}
const FROM_APP = ["draftNow", "persistDraft", "loadText", "offerDraft", "adoptCopies", "adoptAsks", "persistKept", "keptFlags", "keptDraft",
  "restoreDraft", "discardDraft", "reloadFromDisk", "keyFor", "scriptKey", "isDirty"].map(source).join("\n");

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

function browser(start = {}) {
  const local = new Map(), files = new Map(Object.entries(start)), open = new Set(); // open: the tabs not closed
  const world = { local, files, open, now: 1000, off: false, full: false, ids: 0 };
  world.words = () => [...local].filter(([k]) => /draft/i.test(k)).map(([, v]) => JSON.parse(v).text).filter((t) => t != null).sort();
  world.tab = () => makeTab(world);
  return world;
}
function makeTab(w) {
  const id = `t${++w.ids}`;
  w.open.add(id);
  const state = { doc: null, name: "", handle: null, savedText: "", asks: [], undo: [], redo: [], pendingDraft: null, conflict: false, saving: false, inBrowser: false, blank: "", guest: false };
  const store = {
    get: (k) => (w.local.has(k) ? JSON.parse(w.local.get(k)) : null),
    set: (k, v) => { if (w.full) return false; w.local.set(k, JSON.stringify(v)); return true; },
    del: (k) => { w.local.delete(k); },
    keys: (prefix) => [...w.local.keys()].filter((k) => k.startsWith(prefix)),
  };
  let banner = null;
  const nothing = () => {};
  const box = {
    state, Doc, Changes, isHelperHandle, helperKeyOf, console,
    Date: class extends Date { static now() { return w.now; } }, clearTimeout: nothing, setTimeout: nothing, draftTimer: 0, opens: 0,
    scriptKeys: { keyOf: (h, name) => (h?.id ? `file:${h.id}` : name) },
    saveText: () => Doc.serialize(state.doc), brollFlags: () => null, setBrollFlags: nothing, brollApi: null, clock: String,
    $: () => ({ hidden: true }), together: null, leaveScript: nothing, holdOpen: async () => {},
    copies: { discard: async () => false }, forget: async () => {}, dropKeys: nothing,
    passedHere: new Set(), seenMarks: new Set(), lastCaret: null, lookFor: null, menuSlash: null, changeBase: null,
    showBanner: (text, actions) => { banner = { text, actions }; }, hideBanner: () => { banner = null; },
    isOpen: (a) => Doc.OPEN_STATUSES.includes(a.status), isBrollAnswer: () => false, byId: (x) => Doc.blockById(state.doc, x),
    settleVoice: nothing, markBase: nothing, reanchorAll: nothing, checkpoint: nothing, changed: () => box.persistDraft(), getCaret: () => null,
    openHandle: async (handle) => { const f = await handle.getFile(); box.loadText(await f.text(), { name: handle.name, handle, modified: f.lastModified }); },
    ...Object.fromEntries(["hideBar", "closeCard", "closeBroll", "renderTop", "renderAll", "renderDerived", "editorJump", "goToPlace", "renderKept",
      "loadBroll", "recogniseHelperFiles", "offerAsks", "brollIfAsks", "adoptKept"].map((n) => [n, nothing])),
  };
  vm.createContext(box);
  vm.runInContext(FROM_APP, box);
  const helper = createStudioHelper({
    client: {
      async readRole(video, role) { const k = `${video}:${role}`; return w.files.has(k) ? { text: w.files.get(k), version: w.files.get(k) } : null; },
      async writeRole(video, role, text, { base } = {}) {
        const k = `${video}:${role}`;
        if (w.off) throw new Error("the helper is off");
        if (base && base !== (w.files.get(k) ?? "none")) throw Object.assign(new Error("changed"), { status: 409 });
        w.files.set(k, text);
        return { version: text };
      },
    },
    getState: () => state, isDirty: () => box.isDirty(), loadScript: (text, o) => box.loadText(text, o), exportPrompter: () => "",
  });
  const saving = box.saving = createSaving({
    script: state,
    editor: { ready: () => !!state.doc, doc: () => state.doc, text: () => box.saveText(), dirty: () => box.isDirty(), paused: () => false },
    files: {
      write: (h, text, extras) => { if (isHelperHandle(h)) return helper.writeHandle(h, text, extras); if (w.off) throw new Error("The disk is full."); w.files.set(h.id, text); return w.now; },
      file: (h) => h.getFile(), permitted: async () => true, pickSave: null, download: nothing,
    },
    browser: null, drafts: store, tab: id, gone: async (t) => !w.open.has(t),
    keys: { of: (h, name) => (isHelperHandle(h) ? helperKeyOf(h) : box.scriptKeys.keyOf(h, name)), adopt: (h) => `file:${h.id}` },
    clock: { now: () => w.now, later: () => 0, cancel: nothing },
    on: { status: nothing, conflict: nothing, written: nothing, done: () => box.persistDraft(), renamed: nothing, placed: nothing },
  });
  return {
    id, state, box, helper, saving,
    text: () => Doc.serialize(state.doc),
    banner: () => banner?.text ?? "",
    async click(label) { banner.actions.find(([l]) => l === label)[1](); await settle(); },
    file: (fileId, name = "script.md") => ({ id: fileId, name, async getFile() { return { lastModified: w.now, text: async () => w.files.get(fileId) }; } }),
    async open(handle) { await box.openHandle(handle); await settle(); },
    async video(v) { await helper.onVideoSelect({ id: v }); await settle(); },
    type(text) { w.now += 10; state.doc = Doc.parse(text); box.persistDraft(); },
    async save() { await saving.save({ auto: true }); await settle(); },
    hide() { box.persistDraft(); saving.flush(); },
    crash() { w.open.delete(id); },
    async close() { this.hide(); await settle(); w.open.delete(id); },
  };
}

test("a Studio video's unsaved words are offered back after a crash, and Restore brings them back (SCRIPT-EDITOR-1)", async () => {
  const w = browser({ "v:script": "# V\n\nOld.\n" }), one = w.tab();
  await one.video("v");
  one.type("# V\n\nNew words.\n");
  w.off = true;
  await one.save();
  one.crash();
  w.off = false;
  w.now += 5000;
  const two = w.tab();
  await two.video("v");
  assert.match(two.banner(), /^Unsaved changes from/);
  assert.equal(two.text(), "# V\n\nOld.\n", "never restored by itself");
  two.hide();
  assert.deepEqual(w.words(), ["# V\n\nNew words.\n"], "the copy stays while the choice waits");
  await two.click("Restore");
  assert.equal(two.text(), "# V\n\nNew words.\n");
  await two.save();
  assert.equal(w.files.get("v:script"), "# V\n\nNew words.\n");
  assert.deepEqual(w.words(), [], "words that are in the file leave no copy behind");
});

test("a Studio video left with unsaved words offers them when it is picked again (SCRIPT-EDITOR-1)", async () => {
  const w = browser({ "v:script": "# V\n", "x:script": "# X\n" }), one = w.tab();
  await one.video("v");
  one.type("# V\n\nMine.\n");
  w.files.set("v:script", "# V\n\nTheirs.\n");
  await one.save();
  await one.video("x");
  w.now += 5000;
  await one.video("v");
  assert.match(one.banner(), /^Unsaved changes from/);
  await one.click("Restore");
  assert.equal(one.text(), "# V\n\nMine.\n");
});

for (const full of [false, true]) {
  test(`"Open that version" offers your own words of a Studio video${full ? ", also when the browser's storage is full" : ""} (SCRIPT-EDITOR-2)`, async () => {
    const w = browser({ "v:script": "# V\n" }), one = w.tab();
    await one.video("v");
    w.full = full;
    one.type("# V\n\nMine.\n");
    w.files.set("v:script", "# V\n\nTheirs.\n");
    await one.save();
    assert.equal(one.state.conflict, true);
    await one.box.reloadFromDisk();
    assert.equal(one.text(), "# V\n\nTheirs.\n");
    assert.match(one.banner(), /^Unsaved changes from/);
    await one.click("Restore");
    assert.equal(one.text(), "# V\n\nMine.\n");
  });
}

test("a tab that saves or hides never deletes or replaces another tab's unsaved words (SCRIPT-EDITOR-4)", async () => {
  for (const last of ["saves", "types"]) {
    const w = browser({ f: "# F\n" }), a = w.tab(), b = w.tab();
    await a.open(a.file("f"));
    await b.open(b.file("f"));
    b.type("# F\n\nFrom B.\n");
    a.type("# F\n\nFrom A.\n");
    if (last === "saves") { await a.save(); a.hide(); }
    assert.ok(w.words().includes("# F\n\nFrom B.\n"), `B's words are kept when A ${last}`);
    b.crash();
    if (last === "types") await a.save();
    await a.close();
    const c = w.tab();
    await c.open(c.file("f"));
    assert.match(c.banner(), /^Unsaved changes from/);
    await c.click("Restore");
    assert.equal(c.text(), "# F\n\nFrom B.\n");
  }
});

test("a late answer in a Studio script kept aside leaves the unsaved words of a browser script.md alone (missed item)", async () => {
  const w = browser({ "v:script": "# V\n", s: "# S\n" }), one = w.tab(), two = w.tab();
  const mine = { name: "script.md", async getFile() { return { lastModified: w.now, text: async () => "# S\n" }; } }; // kept by name
  await two.open(mine);
  two.type("# S\n\nNot saved.\n");
  const kept = { handle: one.helper.makeHandle("v"), name: "script.md", doc: Doc.parse("# V\n\nThe answer.\n"), savedText: "# V\n", asks: [] };
  one.box.persistKept(kept);
  assert.ok(w.words().includes("# S\n\nNot saved.\n"), "the browser script's copy is not replaced");
  // The same for a copy an older version of the editor kept under the bare name.
  w.local.set("draft:script.md", JSON.stringify({ text: "# S\n\nBefore.\n", at: 5, asks: [] }));
  one.box.persistKept(kept);
  assert.deepEqual(w.words(), ["# S\n\nBefore.\n", "# S\n\nNot saved.\n", "# V\n\nThe answer.\n"]);
  kept.savedText = "# V\n\nThe answer.\n";
  one.box.persistKept(kept);
  assert.deepEqual(w.words(), ["# S\n\nBefore.\n", "# S\n\nNot saved.\n"]);
  // The answer that could not be written comes back with its own video.
  kept.savedText = "# V\n";
  one.box.persistKept(kept);
  one.crash();
  const three = w.tab();
  await three.video("v");
  await three.click("Restore");
  assert.equal(three.text(), "# V\n\nThe answer.\n");
});

test("a late answer never replaces the copy of the same video opened again in this tab", async () => {
  const w = browser({ "v:script": "# V\n" }), one = w.tab();
  await one.video("v");
  one.type("# V\n\nTyped here.\n");
  one.box.persistKept({ handle: one.helper.makeHandle("v"), name: "script.md", doc: Doc.parse("# V\n"), savedText: "# V\n", asks: [] });
  assert.deepEqual(w.words(), ["# V\n\nTyped here.\n"]);
});

test("words kept by an older version of the editor are still found, however old, and go once they are in the file", async () => {
  const w = browser({ f: "# F\n" });
  w.local.set("draft:file:f", JSON.stringify({ text: "# F\n\nFrom before.\n", at: 1, asks: [] }));
  const one = w.tab();
  await one.open(one.file("f"));
  assert.match(one.banner(), /^Unsaved changes from/);
  await one.click("Restore");
  await one.save();
  await one.close();
  assert.equal(w.files.get("f"), "# F\n\nFrom before.\n");
  assert.equal(w.local.size, 0);
});

test("Discard is final for the words of a closed tab, and offers the next closed tab's words", async () => {
  const w = browser({ f: "# F\n" });
  for (const words of ["# F\n\nFirst.\n", "# F\n\nSecond.\n"]) {
    const t = w.tab();
    await t.open(t.file("f"));
    if (t.banner()) { t.state.pendingDraft = null; } // typed in a tab opened before the other one crashed
    t.type(words);
    t.crash();
  }
  const one = w.tab();
  await one.open(one.file("f"));
  await one.click("Discard");
  assert.deepEqual(w.words(), ["# F\n\nFirst.\n"], "the newest was offered first");
  assert.match(one.banner(), /^Unsaved changes from/);
  await one.click("Discard");
  assert.equal(one.banner(), "");
  await one.close();
  const next = w.tab();
  await next.open(next.file("f"));
  assert.equal(next.banner(), "");
  assert.deepEqual(w.words(), []);
});

test("Discard in one tab leaves the words of a tab that is still open, and does not ask about them again there", async () => {
  const w = browser({ f: "# F\n" }), a = w.tab(), b = w.tab(), file = b.file("f");
  await a.open(a.file("f"));
  a.type("# F\n\nStill typing.\n");
  await b.open(file);
  assert.match(b.banner(), /^Unsaved changes from/);
  await b.click("Discard");
  await b.open(file);
  assert.equal(b.banner(), "", "discarded here: not offered here again");
  await b.close();
  assert.deepEqual(w.words(), ["# F\n\nStill typing.\n"]);
  a.crash();
  const c = w.tab();
  await c.open(c.file("f"));
  await c.click("Restore");
  assert.equal(c.text(), "# F\n\nStill typing.\n");
});

test("open asks of a closed tab come back once: the tab that takes them over is the only one that keeps them", async () => {
  const w = browser({ f: "# F\n\nSome words here.\n" }), one = w.tab();
  await one.open(one.file("f"));
  const b = one.state.doc.blocks.find((x) => Doc.contentOf(x).startsWith("Some"));
  one.state.asks.push({ id: "q", scope: "selection", action: "simpler", status: "waiting", blockId: b.id, quote: "words", start: 5, end: 10 });
  await one.close();
  const two = w.tab();
  await two.open(two.file("f"));
  assert.equal(two.state.asks.map((a) => a.id).join(), "q");
  two.state.asks[0].status = "undone";
  await two.close();
  const three = w.tab();
  await three.open(three.file("f"));
  assert.equal(three.state.asks.length, 0);
  assert.equal(w.local.size, 0);
});

test("words that reached their file after the script was left are not offered later, when the file has moved on", async () => {
  const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab();
  await one.open(one.file("f"));
  one.type("# F\n\nSaved on leaving.\n");
  await one.open(one.file("g"));
  assert.equal(w.files.get("f"), "# F\n\nSaved on leaving.\n");
  w.files.set("f", "# F\n\nChanged by another program.\n");
  await one.open(one.file("f"));
  assert.equal(one.banner(), "");
});

test("a renamed script takes the copies of closed tabs along; an open tab's copy stays where that tab writes it", async () => {
  const w = browser(), one = w.tab(), gone = w.tab(), still = w.tab();
  const words = (text) => ({ text, at: w.now, asks: [] });
  one.saving.drafts.set("a.md", words("one"));
  gone.saving.drafts.set("a.md", words("gone"));
  still.saving.drafts.set("a.md", words("still"));
  w.local.set("draft:a.md", JSON.stringify(words("before")));
  gone.crash();
  one.saving.drafts.move("a.md", "b.md", { clear: true });
  await settle();
  assert.deepEqual(one.saving.drafts.all("b.md").map((c) => c.draft.text).sort(), ["before", "gone", "one"]);
  assert.deepEqual(one.saving.drafts.all("a.md").map((c) => c.draft.text), ["still"]);
  // Deleting the script (or writing over its file) lets go of everything but the open tab's copy.
  one.saving.drafts.drop("b.md");
  one.saving.drafts.drop("a.md");
  await settle();
  assert.deepEqual(w.words(), ["still"]);
});

test("a copy that can't be told to be from a closed tab stays, and is still offered", async () => {
  const w = browser({ f: "# F\n" }), one = w.tab(), two = w.tab();
  await one.open(one.file("f"));
  one.type("# F\n\nMine.\n");
  one.crash();
  w.open.has = () => { throw new Error("the locks can't be asked"); };
  await two.open(two.file("f"));
  await two.click("Discard");
  assert.equal(two.banner(), "");
  assert.deepEqual(w.words(), ["# F\n\nMine.\n"]);
});

test("app: each tab has an id of its own and holds it, and local storage can list the drafts", () => {
  assert.match(APP, /const tabId = Doc\.newId\(\d+\);/);
  assert.match(APP, /\n  tab: tabId,\n  gone: async \(id\) => !!navigator\.locks\?\.query && !\(await filesInUse\.elsewhere\(`tab:\$\{id\}`\)\),/);
  assert.match(APP, /\nfilesInUse\.hold\(`tab:\$\{tabId\}`\);/);
  assert.match(APP, /\n  keys\(prefix\) \{/);
  assert.doesNotMatch(APP, /scriptKeys\.keyOf\((?!handle, name\))/, "every draft and B-roll key of a script goes through keyFor");
});

test("a late answer that can't be written keeps the typed words of the same video opened again, and is offered itself", async () => {
  const w = browser({ "v:script": "# V\n" }), one = w.tab();
  await one.video("v");
  one.type("# V\n\nTyped here.\n");
  const kept = { handle: one.helper.makeHandle("v"), name: "script.md", doc: Doc.parse("# V\n\nThe answer.\n"), savedText: "# V\n", asks: [] };
  w.off = true;
  await one.saving.saveLeft({ handle: kept.handle, name: kept.name, text: Doc.serialize(kept.doc), browser: false, savedText: kept.savedText });
  one.box.persistKept(kept);
  assert.deepEqual(w.words(), ["# V\n\nThe answer.\n", "# V\n\nTyped here.\n"]);
  one.type("# V\n"); // typed away again: nothing of its own to keep
  one.hide();
  assert.deepEqual(w.words(), ["# V\n\nThe answer.\n"]);
  one.crash();
  const two = w.tab();
  await two.video("v");
  await two.click("Restore");
  assert.equal(two.text(), "# V\n\nThe answer.\n");
});

test("Discard with another tab's words next: the open asks of the discarded copy come along, whatever the next choice is", async () => {
  for (const next of ["Discard", "Restore"]) {
    const w = browser({ f: "# F\n\nSome words here.\n" });
    const ask = { id: "q", scope: "selection", action: "simpler", status: "waiting", blockId: "gone", quote: "words", start: 5, end: 10 };
    w.local.set("tabDraft:x:file:f", JSON.stringify({ text: "# F\n\nSome words here. New.\n", at: 9, asks: [ask] }));
    w.local.set("tabDraft:y:file:f", JSON.stringify({ text: "# F\n\nSome words here. Old.\n", at: 8, asks: [ask] }));
    const one = w.tab();
    await one.open(one.file("f"));
    await one.click("Discard");
    await one.click(next);
    assert.equal(one.state.asks.map((a) => a.id).join(), "q", next);
  }
});
