// TOOLS-654: unsaved words always come back. The editor's own opening, drafting and Restore/Discard steps (read from
// public/app.js) run here with the real saving, document and Studio helper modules, in tabs that share one local
// storage and one set of files. A tab can be closed, or crash (nothing runs on the way out).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as Doc from "../public/doc.js";
import { readNewLink } from "../public/new-link.js";
import * as Aside from "../public/aside.js";
import * as Changes from "../public/changes.js";
import { createLeftCopies, createSaving, sameWords, underFreeName } from "../public/saving.js";
import { createStudioHelper, isHelperHandle, sameHelperHandle, helperKeyOf, writtenStore } from "../public/studio-helper.js";

const APP = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// A function or one-line const as app.js has it; a name app.js does not have fails here.
function source(name) {
  const fn = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(APP)?.index;
  if (fn !== undefined) return APP.slice(fn, APP.indexOf("\n}", fn) + 2);
  const line = new RegExp(`^const ${name} = .*;`, "m").exec(APP)?.[0];
  if (!line) throw new Error(`app.js has no ${name}`);
  return line.replace("const", "var");
}
const FROM_APP = ["displayName", "draftNow", "persistDraft", "loadText", "offerDraft", "adoptCopies", "adoptAsks", "persistKept", "keptFlags", "keptDraft",
  "restoreDraft", "discardDraft", "reloadFromDisk", "keyFor", "scriptKey", "isDirty", "takeNumber", "isNewest", "READ_WAIT_MS", "inTime", "OVERTAKEN", "openHandle", "newScript", "makeScript", "openSample", "openScript", "openBlockers", "busyChoice", "notKept", "replaceScript", "saveKept", "followTitle", "moveKeys",
  "isOpening", "wordsKept", "showSaveFailure", "helperSaveExtras", "prompterMissed", "prompterSaved", "retryPrompter", "addToQuestion", "quietLine", "openProblem",
  "fillLine", "showBanner", "hideBanner", "clearBanner", "askConflict", "askGone", "GONE", "lineOnScreen", "markQuestion", "questionOnScreen"].map(source).join("\n");

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

// Just enough of an element for the line at the top: its words, its buttons and what a click does.
function element() {
  const kids = [];
  let own = "";
  return {
    hidden: true, dataset: {}, kids, append: (...x) => { kids.push(...x); }, replaceChildren: () => { kids.length = 0; }, querySelector: () => kids[0] ?? null,
    get textContent() { return own + kids.map((k) => k.textContent).join(""); }, set textContent(t) { own = t; kids.length = 0; },
    addEventListener(_, fn) { this.press = fn; },
  };
}
function browser(start = {}) {
  const local = new Map(), files = new Map(Object.entries(start)), open = new Set(); // open: the tabs not closed
  // off: no file can be written; unread: the helper reads nothing; full: local storage takes nothing more; slow: a promise the next file write waits for.
  const world = { local, files, open, now: 1000, off: false, full: false, slow: null, failOnce: false, unread: false, ids: 0 };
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
  const page = new Map();
  const $ = (sel) => page.get(sel) ?? page.set(sel, element()).get(sel);
  const nothing = () => {};
  const kept = { getItem: (k) => w.local.get(k) ?? null, setItem(k, v) { if (w.full) throw new Error("full"); w.local.set(k, v); } }; // the browser's local storage: it outlives the tab
  const box = {
    state, Doc, Changes, underFreeName, isHelperHandle, helperKeyOf, console, scriptsDir: async () => ({}),
    Date: class extends Date { static now() { return w.now; } }, clearTimeout: nothing, setTimeout: nothing, draftTimer: 0, opens: 0,
    scriptKeys: { forFile: async () => {}, keyOf: (h, name) => (h?.id ? `file:${h.id}` : name) },
    saveText: () => Doc.serialize(state.doc), brollLink: () => null, brollFlags: () => null, setBrollFlags: nothing, brollApi: null, clock: String,
    $, h: element, replaced: null, lineSeq: 0, conflictAt: 0, typing: false, together: null, leaveScript: nothing, holdOpen: async () => {},
    copies: { discard: async () => false, rename: async (h, name) => { w.files.set(name, w.files.get(h.name)); w.files.delete(h.name); h.name = name; return true; } }, forget: async () => {}, dropKeys: nothing,
    passedHere: new Set(), seenMarks: new Set(), lastCaret: null, lookFor: null, menuSlash: null, changeBase: null,
    isOpen: (a) => Doc.OPEN_STATUSES.includes(a.status), isBrollAnswer: () => false, byId: (x) => Doc.blockById(state.doc, x),
    settleVoice: nothing, markBase: nothing, reanchorAll: nothing, checkpoint: nothing, changed: () => box.persistDraft(), getCaret: () => null,
    askedSeq: 0, numbers: 0, making: 0, LS: "", writtenStore, localStorage: kept, slash: {}, brollStatus: () => "none", deleting: [], sameFile: async (a, b) => a === b || (!!a && !!b && (a.helper || b.helper ? sameHelperHandle(a, b) : a.id === b.id && a.name === b.name)),
    keptFor: async () => null, isInBrowser: async (h) => !h.id, placeFor: async () => null, remember: async () => {},
    openFile: nothing, emptyNote: nothing, browserSaving: false, askingToOpen: null, askingSeq: 0, scriptProblem: () => "", selectTitle: nothing, renderSaveState: nothing,
    nameTaken: async () => () => false, updateRecent: async () => {}, keyed: async (fn) => fn(), listsHeld: async (names, fn) => fn(), LATER_MS: 1, idbLinkedNames: async () => [], store,
    readKept: async () => null,
    ...Object.fromEntries(["hideBar", "closeCard", "closeBroll", "renderTop", "renderAll", "renderDerived", "editorJump", "goToPlace", "renderKept",
      "loadBroll", "recogniseHelperFiles", "offerAsks", "brollIfAsks", "adoptKept", "dropKept"].map((n) => [n, nothing])),
  };
  vm.createContext(box);
  vm.runInContext(FROM_APP, box);
  const helper = createStudioHelper({
    client: {
      async readRole(video, role) { await w.reading?.(video, role); if (w.unread) throw new Error("the helper does not answer"); const k = `${video}:${role}`; return w.files.has(k) ? { text: w.files.get(k), version: w.files.get(k) } : null; },
      async writeRole(video, role, text, { base } = {}) {
        const k = `${video}:${role}`;
        if (w.off || w.locked === role) throw new Error("the helper is off");
        if (base && base !== (w.files.get(k) ?? "none")) throw Object.assign(new Error("changed"), { status: 409 });
        w.files.set(k, text);
        return { version: text };
      },
    },
    getState: () => state, isDirty: () => box.isDirty(), isActivelyTyping: () => box.typing, takeNumber: () => box.takeNumber(),
    showSwitchBanner: (video, proceed) => box.showBanner("Unsaved edits", [["Open it", () => { box.hideBanner(); proceed(); }], ["Stay here", box.hideBanner]]),
    loadScript: vm.runInContext(/^  loadScript: (.*),$/m.exec(APP)[1], box), exportPrompter: Doc.exportPrompter, written: writtenStore(() => kept, "helperWrote:"),
    onPrompter: (handle, ok) => box.prompterSaved(handle, ok),
  });
  box.studioHelper = helper;
  const saving = box.saving = createSaving({
    script: state,
    editor: { ready: () => !!state.doc, doc: () => state.doc, text: () => box.saveText(), extras: () => (isHelperHandle(state.handle) ? box.helperSaveExtras() : undefined), draft: () => box.draftNow(), dirty: () => box.isDirty(), paused: () => false },
    files: {
      write: async (h, text, extras) => {
        if (w.slow) { const wait = w.slow; w.slow = null; await wait; }
        if (isHelperHandle(h)) return helper.writeHandle(h, text, extras);
        if (w.off || w.failOnce) { w.failOnce = false; throw new Error("The disk is full."); }
        w.files.set(h.id ?? h.name, text);
        return w.now;
      },
      file: (h) => h.getFile(), permitted: async () => true, pickSave: null, download: w.download ?? nothing,
    },
    browser: w.browser ?? null, drafts: store, tab: id, gone: async (t) => !w.open.has(t),
    keys: { of: (h, name) => (isHelperHandle(h) ? helperKeyOf(h) : box.scriptKeys.keyOf(h, name)), adopt: (h) => `file:${h.id}` },
    clock: { now: () => w.now, later: w.later ?? (() => 0), cancel: nothing },
    on: { status: nothing, conflict: (at) => box.askConflict(at), gone: () => box.askGone(), leftGone: (h) => box.leftGone(h), written: (h) => box.followTitle(h), done: () => box.persistDraft(), renamed: w.renamed ?? nothing, placed: nothing },
  });
  return {
    id, state, box, helper, saving,
    text: () => Doc.serialize(state.doc),
    banner: () => ($("#banner").hidden ? "" : $("#banner").kids[0].textContent),
    choices: () => ($("#banner").hidden ? [] : $("#banner").kids.slice(1).map((b) => b.textContent)),
    async click(label) { $("#banner").kids.find((b) => b.textContent === label).press(); await settle(); },
    file: (fileId, name = "script.md") => ({ id: fileId, name, async getFile() { return { lastModified: w.now, text: async () => w.files.get(fileId) }; } }),
    // A script in the browser, kept by its name.
    script: (name) => ({ name, move() {}, async getFile() { return { lastModified: w.now, text: async () => w.files.get(this.name) }; } }),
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

test("Restore of another tab's newer words keeps the words this tab left itself, and offers them next", async () => {
  for (const end of ["saves", "goes on typing"]) {
    const w = browser({ f: "# F\n", g: "# G\n" }), a = w.tab(), b = w.tab();
    await a.open(a.file("f"));
    a.type("# F\n\nFrom A.\n");
    w.files.set("f", "# F\n\nFrom outside.\n");
    await a.save();
    assert.equal(a.state.conflict, true);
    await a.open(a.file("g"));
    await b.open(b.file("f"));
    b.state.pendingDraft = null; // b had it open before a left its words
    b.type("# F\n\nFrom B.\n");
    b.crash();
    await a.open(a.file("f"));
    await a.click("Restore");
    assert.equal(a.text(), "# F\n\nFrom B.\n", "the newest first");
    if (end === "saves") await a.save(); else a.type("# F\n\nFrom B, and on.\n");
    a.hide();
    await settle();
    assert.ok(w.words().includes("# F\n\nFrom A.\n"), `A's own words are still kept when it ${end}`);
    await a.save();
    await a.open(a.file("g"));
    await a.open(a.file("f"));
    assert.match(a.banner(), /^Unsaved changes from/);
    await a.click("Restore");
    assert.equal(a.text(), "# F\n\nFrom A.\n");
    await a.save();
    await a.close();
    assert.deepEqual(w.words(), [], "nothing stays once they are in the file");
  }
});

test("words set aside in a tab that is still open are not another tab's to delete", async () => {
  const w = browser({ f: "# F\n", g: "# G\n" }), a = w.tab(), b = w.tab(), c = w.tab();
  await a.open(a.file("f"));
  a.type("# F\n\nFrom A.\n");
  b.saving.drafts.set("file:f", { text: "# F\n\nFrom B.\n", at: 9999, asks: [] });
  w.off = true;
  await a.open(a.file("g"));
  await a.open(a.file("f"));
  await a.click("Restore");
  assert.equal(a.text(), "# F\n\nFrom B.\n");
  await c.open(c.file("f"));
  while (c.banner()) await c.click("Discard");
  assert.ok(w.words().includes("# F\n\nFrom A.\n"));
});

test("a script whose words can be neither saved nor kept stays open, and the line on screen says so", async () => {
  const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab();
  await one.open(one.file("f"));
  w.full = true;
  one.type("# F\n\nMine.\n");
  w.files.set("f", "# F\n\nTheirs.\n");
  await one.save();
  assert.equal(one.state.conflict, true);
  await one.open(one.file("g"));
  assert.equal(one.text(), "# F\n\nMine.\n");
  assert.match(one.banner(), /^The file changed on disk at.* · Couldn't open script\.md: this browser can't keep the unsaved words here/);
  await one.click("Save mine");
  await one.open(one.file("g"));
  assert.equal(one.text(), "# G\n");
  assert.equal(w.files.get("f"), "# F\n\nMine.\n");
});

test("with the browser's storage full, a script that can be saved is saved before another one opens; one that can't stays", async () => {
  for (const off of [false, true]) {
    const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab();
    await one.open(one.file("f"));
    w.full = true;
    w.off = off;
    one.type("# F\n\nMine.\n");
    await one.open(one.file("g"));
    assert.equal(one.text(), off ? "# F\n\nMine.\n" : "# G\n");
    if (off) assert.match(one.banner(), /can't keep the unsaved words here/);
    else assert.equal(w.files.get("f"), "# F\n\nMine.\n");
  }
});

test("words on offer that the full storage could not take stay until the person chooses", async () => {
  const w = browser({ f: "# F\n", g: "# G\n", "v:script": "# V\n" }), one = w.tab(), file = one.file("f");
  await one.open(file);
  w.full = true;
  one.type("# F\n\nMine.\n");
  w.files.set("f", "# F\n\nTheirs.\n");
  await one.save();
  await one.click("Open that version");
  for (const next of [one.file("g"), file]) {
    await one.open(next);
    assert.equal(one.state.handle, file);
    assert.ok(one.state.pendingDraft, "still on offer");
  }
  await one.video("v");
  assert.equal(one.state.handle, file, "a Studio video does not take its place either");
  assert.match(one.banner(), /^Couldn't open v\. Choose Restore or Discard first$/);
  await one.click("Restore");
  assert.equal(one.text(), "# F\n\nMine.\n");
});

test("a title that changes while the browser's storage is full leaves the script under the name its unsaved words are kept by", async () => {
  const w = browser({ "old.md": "# Old\n" }), gone = w.tab(), one = w.tab();
  await gone.open(gone.script("old.md"));
  gone.type("# Old\n\nNot saved.\n");
  gone.crash();
  w.local.set("draft:old.md", JSON.stringify({ text: "# Old\n\nFrom before.\n", at: 1, asks: [] }));
  const mine = one.script("old.md");
  await one.open(mine);
  one.state.pendingDraft = null; // typed in a tab opened before the other one crashed
  w.full = true;
  one.type("# New\n");
  await one.save();
  assert.equal(w.files.get(one.state.name), "# New\n", "saved all the same");
  const next = w.tab();
  await next.open(next.script(one.state.name));
  assert.match(next.banner(), /^Unsaved changes from/, "still found under the script's name");
  // With room again the next save gives the script its title's name, and the words go along.
  w.full = false;
  one.type("# New\n\nMore.\n");
  await one.save();
  assert.equal(one.state.name, "new.md");
  const last = w.tab();
  await last.open(last.script("new.md"));
  assert.match(last.banner(), /^Unsaved changes from/);
  assert.deepEqual([...w.local.keys()].filter((k) => k.endsWith("old.md")), []);
});

test("a rename the browser refuses leaves no copies of the words under the new name", async () => {
  const w = browser({ "old.md": "# Old\n" }), one = w.tab();
  w.local.set("draft:old.md", JSON.stringify({ text: null, at: 1, asks: [{ id: "q", scope: "script", action: "ask", status: "waiting" }] }));
  await one.open(one.script("old.md"));
  one.box.copies.rename = async () => false;
  one.type("# New\n");
  await one.save();
  assert.equal(one.state.name, "old.md");
  assert.deepEqual([...w.local.keys()].filter((k) => k.endsWith("new.md")), []);
});

test("words discarded while their save still ran do not come back when that save fails, nor reach the file", async () => {
  for (const fails of [true, false]) {
    const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab(), f = one.file("f"), g = one.file("g");
    let go;
    await one.open(g);
    one.type("# G\n\nSlow.\n");
    w.slow = new Promise((r) => { go = r; });
    one.save();
    await one.open(f); // f's own save waits behind g's
    one.type("# F\n\nDropped.\n");
    await one.open(g);
    await one.open(f);
    assert.match(one.banner(), /^Unsaved changes from/);
    await one.click("Discard");
    await one.open(g);
    w.off = fails;
    go();
    await settle();
    w.off = false;
    assert.ok(!w.words().includes("# F\n\nDropped.\n"), "not kept again");
    assert.equal(w.files.get("f"), "# F\n", "not written");
    await one.open(f);
    assert.equal(one.banner(), "");
  }
});

test("a running save that fails after Discard brings nothing back; the same words typed again are kept", async () => {
  const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab(), f = one.file("f");
  let go;
  await one.open(f);
  one.type("# F\n\nDropped.\n");
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  await one.open(one.file("g"));
  await one.open(f);
  await one.click("Discard");
  await one.open(one.file("g"));
  w.off = true;
  go();
  await settle();
  assert.deepEqual(w.words(), []);
  await one.open(f);
  assert.equal(one.banner(), "");
  one.type("# F\n\nDropped.\n");
  await one.open(one.file("g"));
  assert.deepEqual(w.words(), ["# F\n\nDropped.\n"]);
});

test("an older save that fails never takes the place of newer words kept since", async () => {
  const w = browser({ f: "# F\n", g: "# G\n" }), one = w.tab(), f = one.file("f");
  let go;
  await one.open(f);
  one.type("# F\n\nOne.\n");
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  one.type("# F\n\nOne two.\n");
  await one.open(one.file("g"));
  w.failOnce = true; // the first write fails, the one after it lands
  go();
  await settle();
  assert.equal(w.files.get("f"), "# F\n\nOne two.\n");
  assert.deepEqual(w.words(), [], "the older words are not left behind as unsaved");
});

test("a background script's answer never replaces what was typed in the same video opened again and left", async () => {
  const w = browser({ "v:script": "# V\n", "x:script": "# X\n" }), one = w.tab();
  const kept = { handle: one.helper.makeHandle("v"), name: "script.md", doc: Doc.parse("# V\n\nThe answer.\n"), savedText: "# V\n", asks: [] };
  await one.video("v");
  one.type("# V\n\nTyped here.\n");
  w.off = true;
  await one.video("x");
  one.box.persistKept(kept);
  assert.deepEqual(w.words(), ["# V\n\nThe answer.\n", "# V\n\nTyped here.\n"]);
  kept.savedText = "# V\n\nThe answer.\n";
  one.box.persistKept(kept);
  assert.deepEqual(w.words(), ["# V\n\nTyped here.\n"]);
});

test("words set aside go along when the script takes its title's name, and are still offered", async () => {
  const w = browser({ "old.md": "# Old\n", g: "# G\n" }), one = w.tab(), two = w.tab(), mine = one.script("old.md");
  await one.open(mine);
  one.type("# Old\n\nFrom A.\n");
  w.files.set("old.md", "# Old\n\nFrom outside.\n");
  await one.save();
  await one.open(one.file("g"));
  w.now += 10;
  two.saving.drafts.set("old.md", { text: "# Old\n\nFrom B.\n", at: w.now, asks: [] });
  two.crash();
  await one.open(mine);
  await one.click("Restore");
  await one.save();
  one.state.doc = Doc.parse("# New\n\nFrom B.\n"); // saved before the pause that keeps a copy
  await one.save();
  assert.equal(one.state.name, "new.md");
  one.type("# New\n\nFrom B, and on.\n");
  await one.save();
  one.hide();
  await settle();
  assert.deepEqual(w.words(), ["# Old\n\nFrom A.\n"]);
  await one.open(one.file("g"));
  await one.open(mine);
  await one.click("Restore");
  assert.equal(one.text(), "# Old\n\nFrom A.\n");
});

test("New script waits too while the words here can be neither saved nor kept", async () => {
  const w = browser({ f: "# F\n" }), one = w.tab();
  await one.open(one.file("f"));
  Object.assign(w, { full: true, off: true });
  one.type("# F\n\nMine.\n");
  await one.box.newScript();
  assert.equal(one.text(), "# F\n\nMine.\n");
  assert.equal(one.banner(), "Couldn't open a new script: this browser can't keep the unsaved words here");
});

for (const opener of ["New script", "an agent's new script"]) {
  test(`words typed while the browser prepares ${opener} are not lost when its storage is full`, async () => {
    const w = browser(), one = w.tab(), { box } = one, dropped = [];
    let made;
    box.loadText("# Demo\n", { name: "demo.md" }); // clean, without a file
    box.browserSaving = true;
    box.createBrowserScript = async (name) => { await new Promise((go) => { made = go; }); return { handle: one.script(name), modified: 1 }; };
    if (opener === "New script") box.scriptsDir = () => new Promise(go => { made = go; });
    box.copies.discard = async (name) => { dropped.push(name); return true; };
    w.full = true;
    const opening = opener === "New script" ? box.newScript() : box.openScript({ markdown: "# Agent\n" });
    await settle();
    one.type("# Demo\n\nTyped meanwhile.\n");
    made();
    const answer = await opening;
    assert.equal(one.text(), "# Demo\n\nTyped meanwhile.\n");
    if (opener === "New script") {
      assert.match(one.banner(), /can't keep the unsaved words here$/);
      assert.deepEqual(dropped, [], "there was no file to discard");
    } else {
      assert.match(answer.result, /^Saved as agent\.md in the person's browser, not opened: .*can't be saved/);
      assert.equal(answer.kept.name, "agent.md", "the agent's words stay in their own file");
    }
  });
}

test("words on offer that the full storage refused stay on offer when another tab keeps newer ones", async () => {
  const w = browser({ f: "# F\n" }), one = w.tab(), two = w.tab(), file = one.file("f");
  await one.open(file);
  w.full = true;
  one.type("# F\n\nFrom A.\n");
  w.files.set("f", "# F\n\nTheirs.\n");
  await one.save();
  await one.click("Open that version");
  w.full = false; // room for the other tab's words only
  w.now += 10;
  two.saving.drafts.set("file:f", { text: "# F\n\nFrom B.\n", at: w.now, asks: [] });
  w.full = true;
  await one.open(file);
  await one.click("Restore");
  assert.equal(one.text(), "# F\n\nFrom A.\n", "the only copy of these words comes first");
  await one.save();
  assert.equal(w.files.get("f"), "# F\n\nFrom A.\n");
  await one.open(file);
  await one.click("Restore");
  assert.equal(one.text(), "# F\n\nFrom B.\n", "the stored ones are offered after it");
});

test("a late answer kept beside the same video opened again keeps the open asks of its script", async () => {
  const w = browser({ "v:script": "# V\n" }), one = w.tab();
  await one.video("v");
  one.type("# V\n\nTyped here.\n");
  const doc = Doc.parse("# V\n\nThe answer.\n"), blockId = doc.blocks.at(-1).id;
  const ask = { id: "a1", scope: "selection", action: "simpler", status: "waiting", blockId, quote: "answer", start: 4, end: 10 };
  w.off = true;
  one.box.saveKept({ handle: one.helper.makeHandle("v"), name: "script.md", doc, savedText: "# V\n", browser: false, asks: [ask] });
  await settle();
  one.type("# V\n");
  one.hide();
  one.crash();
  const two = w.tab();
  await two.video("v");
  await two.click("Restore");
  assert.equal(two.text(), "# V\n\nThe answer.\n");
  assert.equal(two.state.asks.map((a) => a.id).join(), "a1");
});

test("a script the person opens while an agent's new one is made is not told that the new one couldn't open", async () => {
  const w = browser({ f: "# F\n" }), one = w.tab(), { box } = one;
  let made;
  await one.open(one.file("f"));
  box.browserSaving = true;
  box.createBrowserScript = async (name) => { await new Promise((go) => { made = go; }); return { handle: one.script(name), modified: 1 }; };
  const opening = box.openScript({ markdown: "# Agent\n" });
  await settle();
  box.takeNumber(); // the person opens the demo
  box.loadText("# Demo\n", { name: "demo.md" });
  Object.assign(w, { full: true, off: true });
  one.type("# Demo\n\nTyped here.\n");
  made();
  assert.match((await opening).result, /not opened: another script opened meanwhile/);
  assert.equal(one.banner(), "");
  assert.equal(one.text(), "# Demo\n\nTyped here.\n");
});

/* ---------- TOOLS-655: saving never blocks or drops your text ---------- */

test("the first save of a new Studio script writes the file, also when the script was left first (SCRIPT-EDITOR-3)", async () => {
  for (const leave of [false, true]) {
    const w = browser({ "x:script": "# X\n" }), one = w.tab();
    await one.video("new");
    one.type("# new\n\nFirst words.\n");
    if (leave) await one.video("x"); else await one.save();
    assert.equal(w.files.get("new:script"), "# new\n\nFirst words.\n");
    assert.equal(one.state.conflict, false);
    assert.equal(one.banner(), "");
    if (leave) continue;
    one.type("# new\n\nFirst words. More.\n");
    await one.save();
    assert.equal(w.files.get("new:script"), "# new\n\nFirst words. More.\n");
  }
});

test("a new Studio script never writes over a file someone else just made, nor brings back one that was deleted", async () => {
  const w = browser(), one = w.tab(), asks = /^The file changed on disk/;
  await one.video("new");
  one.type("# new\n\nMine.\n");
  w.files.set("new:script", "# Theirs\n");
  await one.save();
  assert.match(one.banner(), asks);
  assert.equal(w.files.get("new:script"), "# Theirs\n");
  // Their file goes again: it has been there, so the question stays.
  w.files.delete("new:script");
  await one.save();
  assert.match(one.banner(), asks);
  assert.equal(w.files.has("new:script"), false);
  await one.click("Save mine");
  assert.equal(w.files.get("new:script"), "# new\n\nMine.\n");
  // Deleted after this script's own save: no save makes it again by itself.
  w.files.delete("new:script");
  one.type("# new\n\nMine, and on.\n");
  await one.save();
  assert.match(one.banner(), asks);
  assert.equal(w.files.has("new:script"), false);
});

async function changedOnDisk() {
  const w = browser({ f: "# F\n", g: "# G\n", "v:script": "# V\n" }), one = w.tab();
  await one.open(one.file("f"));
  one.type("# F\n\nMine.\n");
  w.files.set("f", "# F\n\nTheirs.\n");
  await one.save();
  assert.deepEqual(one.choices(), ["Save mine", "Open that version"]);
  return { w, one };
}

test("the changed-on-disk question stays when another line comes: a file that can't be opened, or a video not switched to (SCRIPT-EDITOR-6)", async () => {
  const { w, one } = await changedOnDisk();
  await one.open({ id: "gone", name: "gone.md", getFile: async () => { throw new Error("NotFoundError"); } });
  assert.match(one.banner(), /^The file changed on disk.* · Couldn't open gone\.md$/);
  assert.deepEqual(one.choices().slice(0, 2), ["Save mine", "Open that version"]);
  one.box.typing = true;
  await one.video("v");
  await one.click("Stay here");
  assert.match(one.banner(), /^The file changed on disk/);
  assert.deepEqual(one.choices(), ["Save mine", "Open that version"]);
  await one.click("Save mine");
  assert.equal(w.files.get("f"), "# F\n\nMine.\n");
  assert.equal(one.banner(), "", "answered: it does not come back");
  one.box.hideBanner();
  assert.equal(one.banner(), "");
});

test("a changed-on-disk question goes with its script, and with that version once it opens", async () => {
  for (const next of ["another script", "that version"]) {
    const { one } = await changedOnDisk();
    if (next === "another script") await one.open(one.file("g")); else await one.click("Open that version");
    one.box.hideBanner();
    assert.equal(one.banner(), "", next);
  }
});

test("\"Open that version\" of a file that can't be read asks again", async () => {
  const { one } = await changedOnDisk();
  one.state.handle.getFile = async () => { throw new Error("NotFoundError"); };
  await one.click("Open that version");
  assert.match(one.banner(), /^The file changed on disk.* · Couldn't open script\.md$/);
  assert.deepEqual(one.choices().slice(0, 2), ["Save mine", "Open that version"]);
});

test("a save that fails after its video was opened again keeps the open asks of its words", async () => {
  const w = browser({ "v:script": "# V\n", "x:script": "# X\n" }), one = w.tab();
  let go;
  await one.video("v");
  one.type("# V\n\nThe words.\n");
  one.state.asks.push({ id: "a1", scope: "selection", action: "simpler", status: "waiting", blockId: one.state.doc.blocks.at(-1).id, quote: "words", start: 4, end: 9 });
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  one.type("# V\n");
  await one.video("x");
  await one.video("v");
  w.off = true;
  go();
  await settle();
  one.crash();
  const two = w.tab();
  await two.video("v");
  await two.click("Restore");
  assert.equal(two.text(), "# V\n\nThe words.\n");
  assert.equal(two.state.asks.map((a) => a.id).join(), "a1");
});

test("a file made for a new Studio script between its check and its write is not written over", async () => {
  const w = browser(), one = w.tab();
  let go;
  await one.video("new");
  one.type("# new\n\nMine.\n");
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  w.files.set("new:script", "# Theirs\n");
  go();
  await settle();
  assert.match(one.banner(), /^The file changed on disk/);
  assert.equal(w.files.get("new:script"), "# Theirs\n");
  await one.click("Save mine");
  assert.equal(w.files.get("new:script"), "# new\n\nMine.\n");
});

test("a new Studio script's file that appears with exactly the starter text is saved into without a question", async () => {
  const w = browser(), one = w.tab();
  await one.video("new");
  const starter = one.text();
  one.type("# new\n\nMine.\n");
  w.files.set("new:script", starter);
  await one.save();
  assert.equal(one.banner(), "");
  assert.equal(one.state.conflict, false);
  assert.equal(w.files.get("new:script"), "# new\n\nMine.\n");
});

test("a file that appears with the starter text and gets another word between the check and the write keeps its words", async () => {
  const w = browser(), one = w.tab();
  let go;
  await one.video("new");
  const starter = one.text();
  one.type("# new\n\nMine.\n");
  w.files.set("new:script", starter);
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  assert.equal(w.slow, null, "the check is done, the write waits");
  w.files.set("new:script", `${starter}Theirs.\n`);
  go();
  await settle();
  assert.match(one.banner(), /^The file changed on disk/);
  assert.equal(w.files.get("new:script"), `${starter}Theirs.\n`);
});

test("Save mine never writes over words that could not be read: it asks again once they can", async () => {
  const w = browser(), one = w.tab();
  let go;
  await one.video("new");
  one.type("# new\n\nMine.\n");
  w.slow = new Promise((r) => { go = r; });
  one.save();
  await settle();
  w.files.set("new:script", "# Theirs\n");
  w.unread = true; // the write is refused, and the read after it fails
  go();
  await settle();
  assert.match(one.banner(), /^The file changed on disk/);
  w.files.set("new:script", "# Theirs\n\nAnd more.\n");
  w.unread = false;
  await one.click("Save mine");
  assert.equal(w.files.get("new:script"), "# Theirs\n\nAnd more.\n");
  assert.match(one.banner(), /^The file changed on disk/, "asked again");
  await one.click("Save mine");
  assert.equal(w.files.get("new:script"), "# new\n\nMine.\n");
  assert.equal(one.state.conflict, false);
});

test("app: a script whose file is gone offers a copy, and stays open while its words have no file (TOOLS-656)", async () => {
  const w = browser({ "a.md": "# A\n", "b.md": "# B\n" }), t = w.tab();
  const missing = { name: "a.md", async getFile() { if (!w.files.has("a.md")) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); return { lastModified: 1, text: async () => w.files.get("a.md") }; } };
  await t.open(missing);
  w.files.delete("a.md");
  t.type("# A\n\nTyped after the delete.\n");
  await t.save();
  assert.equal(t.banner(), "a.md is gone: it was renamed or deleted elsewhere");
  assert.deepEqual(t.choices(), ["Save a copy"]);
  await t.open(t.script("b.md"));
  assert.equal(t.text(), "# A\n\nTyped after the delete.\n", "nothing else opens over words that have no file");
  assert.equal(t.banner(), "a.md is gone: it was renamed or deleted elsewhere · Couldn't open b.md: save a copy of a.md first");
  t.box.quietLine("Another line", ["Do it", () => {}]);
  assert.deepEqual(t.choices(), ["Save a copy", "Do it"], "another line leaves the offer standing");
  assert.equal(w.files.has("a.md"), false, "never made again by itself");
  t.type("# A\n");
  await t.open(t.script("b.md"));
  assert.equal(t.text(), "# B\n", "with nothing unsaved it can be left");
  assert.equal(t.state.gone, false);
});

// A tab as the app has it when the person leaves a script while the agent still works in it: kept aside, for real.
function tabWithAsides(w) {
  const t = w.tab(), held = [], source2 = ["leaveScript", "keptFor", "dropKept", "holdOpen", "leftGone", "saveKept"].map(source).join("\n");
  Object.assign(t.box, {
    Aside, sameWords, asides: [], places: [], RECENT_MAX: 9, ui: { view: "script" }, scrollY: 0, commandNow: () => null, brollShots: () => [], renderKept() {},
    copies: { open: async (names) => { held.push([names].flat().filter(Boolean)); } }, isInBrowser: async () => true, adoptKept(k) { t.state.asks = k.asks; },
  });
  vm.runInContext(source2, t.box);
  return Object.assign(t, { held });
}
test("app: a browser script left while its agent works stays held, and when its file is gone its words are offered from memory (TOOLS-656)", async () => {
  const w = browser({ "a.md": "# A\n\nSome words.\n", "b.md": "# B\n" }), t = tabWithAsides(w);
  const a = t.script("a.md"), read = a.getFile;
  a.getFile = async function () { if (!w.files.has("a.md")) throw Object.assign(new Error("gone"), { name: "NotFoundError" }); return read.call(this); };
  await t.open(a);
  const block = t.state.doc.blocks.find((x) => x.type === "para");
  t.state.asks.push({ id: "q", scope: "selection", action: "shorter", status: "waiting", blockId: block.id, start: 0, end: 4, quote: "Some" });
  await t.open(t.script("b.md"));
  assert.deepEqual([t.state.name, t.held.at(-1).sort()], ["b.md", ["a.md", "b.md"]], "the script kept aside is held for the other tabs");
  // Its file goes all the same (a browser without Web Locks); then the agent's answer comes.
  w.files.delete("a.md");
  const kept = t.box.asides[0];
  kept.doc = Doc.parse("# A\n\nThe agent's words.\n");
  t.box.saveKept(kept);
  await settle();
  assert.deepEqual([t.banner(), t.choices(), w.files.has("a.md")], ["a.md is gone: it was renamed or deleted elsewhere", ["Open it"], false]);
  await t.click("Open it");
  assert.equal(t.text(), "# A\n\nThe agent's words.\n");
  assert.deepEqual([t.state.gone, t.banner(), t.choices(), t.box.asides.length], [true, "a.md is gone: it was renamed or deleted elsewhere", ["Save a copy"], 0]);
});

/* ---------- TOOLS-657: the right script opens, and the prompter file stays current ---------- */

// The person asks the agent something in the video that is open, about the words "Some words", and the agent takes it.
function askTaken(t, id = "q") {
  const block = t.state.doc.blocks.find((b) => b.type === "para");
  t.state.asks.push({ id, scope: "selection", action: "shorter", status: "taken", takenAt: new Date(1000).toISOString(), blockId: block.id, start: 0, end: 10, quote: "Some words" });
}
// The same tab with the app's own answer to an ask in a script kept aside, and the line its live region says.
function tabWithAgent(w) {
  const t = tabWithAsides(w);
  Object.assign(t.box, { UNDO_LIMIT: 300, agentBy: () => ({ id: "agent:claude", name: "Claude" }), isInBrowser: async (h) => !h.id && !isHelperHandle(h) });
  vm.runInContext(source("answerKept"), t.box);
  t.answer = async (id, text) => { const s = t.box.asides.find((x) => x.asks.some((a) => a.id === id)); const said = t.box.answerKept(s, s.asks.find((a) => a.id === id), { kind: "replace", text }); await settle(); return said; };
  return t;
}
// Pause deletion after the editor releases its hold on a script with a taken ask.
async function deletingTab(outcome) {
  const w = browser({ "a.md": "# A\n\nSome words here.\n", "b.md": "# B\n" });
  const t = tabWithAgent(w), hold = gate();
  await t.open(t.script("a.md"));
  askTaken(t);
  await t.open(t.script("b.md"));
  const kept = t.box.asides[0];
  vm.runInContext(["deleteBrowserScript", "handleCall"].map(source).join("\n"), t.box);
  Object.assign(t.box, { nameShared: async () => false, lastHandle: null, WebSocket: { OPEN: 1 } });
  Object.assign(t.box.copies, {
    elsewhere: async () => false,
    remove: async () => {
      await hold.pass();
      if (outcome === "error") throw new DOMException("Unsupported", "NotSupportedError");
      if (outcome === "busy") return false;
      return { id: "held" };
    },
  });
  const remove = () => t.box.deleteBrowserScript({ name: kept.name, handle: kept.handle });
  const reply = (kind = "replace") => {
    let response;
    t.box.handleCall({ id: 1, tool: "answer_ask", args: { askId: "q", kind, text: "Few words" } },
      { readyState: 1, send: message => { response = JSON.parse(message); } });
    return response;
  };
  return { w, t, kept, hold, remove, reply };
}
// Use the menu and the real file checks. Only the final move is a stand-in.
async function replyMenu() {
  const tab = await deletingTab("deleted");
  const { w, t, kept } = tab;
  const held = [];
  const handle = name => ({
    name, kind: "file", isSameEntry: async other => other.name === name,
    getFile: async () => new File([w.files.get(name)], name, { lastModified: w.now }),
  });
  const dir = {
    async *values() { for (const name of w.files.keys()) yield handle(name); },
    getFileHandle: async name => handle(name),
  };
  const copies = createLeftCopies({
    store: t.box.store, dir: async () => dir,
    hold: async (chosen, verify) => {
      const current = await verify();
      held.push(await (await current.getFile()).text());
      w.files.delete(chosen.name);
      return { id: "held" };
    },
  });
  const h = (_, className) => ({
    ...element(), className, isConnected: true, setAttribute(k, v) { this[k] = v; },
    addEventListener(event, fn) { this[event] = fn; }, insertAdjacentHTML() {},
    focus() { t.box.document.activeElement = this; },
  });
  Object.assign(t.box, {
    h, copies, recentScripts: copies.list, listToken: 0, listFor: null, document: {}, fine: { matches: true },
    rowData: new WeakMap(), rowEnd: h, icon: () => "", showDeleted() {}, checkDeletedScripts() {}, recoveryRow: h,
  });
  const list = t.box.$("#scriptList");
  list.children = list.kids;
  t.box.$("#scriptSearch").value = "";
  vm.runInContext(source("renderScriptList"), t.box);
  await t.box.holdOpen();
  await t.box.renderScriptList();
  const row = () => list.kids.find(li => t.box.rowData.get(li)?.name === kept.name);
  const button = () => row().kids[1];
  button().focus();
  await button().click();
  assert.ok("confirm" in button().dataset);
  return { ...tab, held, button, row, notice: t.box.$("#scriptNotice") };
}

test("a reply saved during Delete refreshes the changed row and requires a fresh confirmation", async () => {
  const { w, t, kept, reply, held, button, row, notice } = await replyMenu();
  const earlier = gate(), original = button();
  kept.writes = earlier.pass();
  assert.ok(reply().result);
  const deletion = original.click();
  await settle();
  earlier.finish();
  await deletion;
  assert.equal(w.files.get("a.md"), "# A\n\nFew words here.\n");
  assert.deepEqual(held, [], "no confirmation for the new words");
  assert.equal(t.box.asides[0], kept);
  assert.equal(kept.gone, false);
  assert.match(notice.textContent, /a\.md changed.*Choose the script again/);
  assert.notEqual(button(), original);
  assert.equal(t.box.document.activeElement, button());
  assert.equal(await t.box.rowData.get(row()).file.text(), w.files.get("a.md"));
  assert.ok(!("confirm" in button().dataset));
  await button().click();
  assert.ok("confirm" in button().dataset);
  assert.deepEqual(held, []);
  await button().click();
  assert.deepEqual(held, ["# A\n\nFew words here.\n"]);
});

test("Delete says why an unsaved reply stopped it and lets the person retry", async () => {
  const { w, t, kept, reply, held, button, notice } = await replyMenu();
  w.off = w.full = true;
  assert.ok(reply().result);
  await button().click();
  assert.deepEqual(held, []);
  assert.equal(t.box.asides[0], kept);
  assert.match(notice.textContent, /agent.s reply couldn.t be saved/i);
  assert.match(button()["aria-label"], /reply couldn.t be saved.*not deleted/i);
  assert.equal(button().textContent, "Not deleted");
  w.full = false;
  await button().click();
  assert.equal(notice.textContent, "");
  await button().click();
  assert.equal(t.saving.drafts.get("a.md").text, "# A\n\nFew words here.\n");
  assert.deepEqual(held, ["# A\n\nSome words here.\n"]);
});

// Run the actual close and hide handlers. A prevented close simulates choosing Stay.
function tabEvents(t) {
  const events = {};
  const register = (name, fn) => { events[name] = fn; };
  Object.assign(t.box, { addEventListener: register, document: { addEventListener: register, visibilityState: "hidden" } });
  const start = APP.indexOf('addEventListener("beforeunload"');
  vm.runInContext(APP.slice(start, APP.indexOf("\n// A tab looked at again", start)), t.box);
  return {
    ...events,
    warns() {
      const event = { preventDefault() { this.prevented = true; } };
      events.beforeunload(event);
      return event.prevented === true && event.returnValue === "";
    },
  };
}

test("closing with full storage warns before losing a background reply, then clears after a file save", async () => {
  const { w, t, kept, reply } = await deletingTab("busy");
  const events = tabEvents(t);
  w.off = w.full = true;
  assert.ok(reply().result);
  await kept.writes;
  assert.equal(w.files.get("a.md"), "# A\n\nSome words here.\n");
  assert.deepEqual(w.words(), []);
  if (!events.warns()) {
    events.pagehide();
    t.crash();
    const next = w.tab();
    await next.open(next.script("a.md"));
    assert.equal(next.text(), "# A\n\nFew words here.\n", "closed without warning and lost the reply");
    return;
  }
  assert.equal(t.text(), "# B\n");
  assert.equal(Doc.serialize(kept.doc), "# A\n\nFew words here.\n");
  w.off = false;
  t.box.saveKept(kept);
  await kept.writes;
  assert.equal(w.files.get("a.md"), "# A\n\nFew words here.\n");
  assert.equal(events.warns(), false, "the reply reached its file even though local storage is still full");
});

test("closing while a reply waits for a save warns immediately and retries the draft", async () => {
  const { w, t, kept, reply } = await deletingTab("busy");
  const events = tabEvents(t), earlier = gate();
  kept.writes = earlier.pass();
  w.off = w.full = true;
  assert.ok(reply().result);
  const warned = events.warns();
  earlier.finish();
  await kept.writes;
  assert.equal(warned, true);
  w.full = false;
  assert.equal(events.warns(), false);
  t.crash();
  const next = w.tab();
  await next.open(next.script("a.md"));
  await next.click("Restore");
  assert.equal(next.text(), "# A\n\nFew words here.\n");
});

for (const event of ["pagehide", "visibilitychange"]) {
  test(event + " retries an unsaved note in a background script before the tab goes away", async () => {
    const { w, t, kept, reply } = await deletingTab("busy");
    const events = tabEvents(t);
    w.full = true;
    assert.ok(reply("note").result);
    await kept.writes;
    assert.equal(events.warns(), true);
    w.full = false;
    events[event]();
    t.crash();
    const next = w.tab();
    await next.open(next.script("a.md"));
    assert.equal(next.state.asks[0].answer.text, "Few words");
  });
}

test("closing with an already saved reply stays quiet when storage fills later", async () => {
  for (const kind of ["note", "replace"]) {
    const { w, t, kept, reply } = await deletingTab("busy");
    w.off = true;
    assert.ok(reply(kind).result);
    await kept.writes;
    w.now++;
    w.full = true;
    assert.equal(tabEvents(t).warns(), false, kind);
  }
});

test("closing still warns for an unsaved note after reopening the script and clears on retry", async () => {
  const { w, t, kept, reply } = await deletingTab("busy");
  const events = tabEvents(t);
  w.full = true;
  assert.ok(reply("note").result);
  await kept.writes;
  await t.open(kept.handle);
  assert.equal(t.state.name, "a.md");
  assert.equal(events.warns(), true);
  w.full = false;
  assert.equal(events.warns(), false);
  assert.equal(t.saving.drafts.get("a.md").asks[0].answer.text, "Few words");
});

test("Delete refuses to lose a queued note when the draft store is full and the file is unchanged", async () => {
  const { w, kept, t, hold, remove, reply } = await deletingTab("deleted");
  const earlier = gate();
  kept.writes = earlier.pass();
  w.full = true;
  assert.ok(reply("note").result);
  const deletion = remove();
  await settle();
  earlier.finish();
  hold.finish();
  await assert.rejects(deletion, /unsaved/i);
  assert.equal(kept.asks[0].answer.text, "Few words");
  assert.equal(t.box.asides[0], kept);
  assert.equal(w.files.get("a.md"), "# A\n\nSome words here.\n");
  w.full = false;
  await remove();
  assert.equal(t.saving.drafts.get("a.md").asks[0].answer.text, "Few words");
});

test("typing and saving stay with the open script while a different one is being deleted", async () => {
  const { w, t, kept, hold, remove } = await deletingTab("busy");
  const deletion = remove();
  await hold.reached;
  await t.open(kept.handle);
  assert.equal(t.state.name, "b.md");
  t.type("# B\n\nOnly the open script changes.\n");
  await t.save();
  assert.equal(w.files.get("b.md"), "# B\n\nOnly the open script changes.\n");
  assert.equal(w.files.get("a.md"), "# A\n\nSome words here.\n");
  hold.finish();
  assert.equal(await deletion, false);
});

test("sharing ends before the script can be deleted from another script's menu", async () => {
  const w = browser({ "a.md": "# A\n", "b.md": "# B\n" }), t = tabWithAgent(w);
  await t.open(t.script("a.md"));
  let stoppedAt;
  t.box.together = { sharing: true, stop() { stoppedAt = t.state.name; this.sharing = false; } };
  await t.open(t.script("b.md"));
  assert.equal(stoppedAt, "a.md");
  assert.equal(t.box.together.sharing, false);
  assert.equal(t.state.name, "b.md");
});

test("Delete refuses to drop an accepted reply if neither file nor draft could be saved", async () => {
  const { w, kept, t, hold, remove, reply } = await deletingTab("deleted");
  w.off = w.full = true;
  assert.ok(reply().result);
  hold.finish();
  await assert.rejects(remove(), /unsaved/i);
  assert.equal(t.box.asides[0], kept);
  assert.equal(Doc.serialize(kept.doc), "# A\n\nFew words here.\n");
  assert.equal(w.files.get("a.md"), "# A\n\nSome words here.\n");
  w.off = w.full = false;
  t.box.saveKept(kept);
  await kept.writes;
  assert.equal(w.files.get("a.md"), "# A\n\nFew words here.\n");
});
for (const outcome of ["error", "busy", "deleted"]) {
  test("answer_ask during Delete gets a refusal before it changes the script: " + outcome, async () => {
    const { w, t, kept, hold, remove, reply } = await deletingTab(outcome);
    const deletion = remove();
    await hold.reached;
    const response = reply();
    hold.finish();
    if (outcome === "error") await assert.rejects(deletion, { name: "NotSupportedError" });
    else await deletion;
    assert.match(response.error, /Delete.*a\.md.*answer it again/);
    assert.equal(Doc.serialize(kept.doc), "# A\n\nSome words here.\n");
    assert.equal(kept.asks[0].status, "taken");
    if (outcome === "deleted") return assert.equal(t.box.asides.length, 0);
    assert.ok(reply().result);
    await kept.writes;
    assert.equal(w.files.get("a.md"), "# A\n\nFew words here.\n");
  });

  test("an answer queued behind an earlier save reaches storage before Delete: " + outcome, async () => {
    const { w, kept, hold, remove, reply } = await deletingTab(outcome);
    const earlier = gate();
    kept.writes = earlier.pass();
    assert.ok(reply().result);
    const deletion = remove();
    await settle();
    earlier.finish();
    await hold.reached;
    const beforeMove = w.files.get("a.md");
    hold.finish();
    if (outcome === "error") await assert.rejects(deletion, { name: "NotSupportedError" });
    else await deletion;
    assert.equal(beforeMove, "# A\n\nFew words here.\n");
  });
}

// The videos whose prompter file is marked as not written, as the app sees it.
const missed = (t) => ["v", "x", "b", "c"].filter((v) => { const m = t.box.prompterMissed, key = `helper:${v}:script`; return m.get ? m.get(key) : m.has(key); });
const VIDEOS = { "v:script": "# V\n\nSome words here.\n", "x:script": "# X\n\nOther.\n" };

test("a video picked again in the Studio picker opens the one copy that was kept aside, with its asks (SCRIPT-EDITOR-8)", async () => {
  const w = browser(VIDEOS), t = tabWithAgent(w);
  await t.video("v");
  askTaken(t);
  await t.video("x");
  assert.equal(t.box.asides.length, 1, "kept aside while the agent works");
  await t.video("v");
  assert.deepEqual([t.state.handle.videoId, t.box.asides.length], ["v", 0], "no old copy stays behind");
  assert.equal(t.state.asks.map((a) => a.id).join(), "q", "the open script has the ask, once");
  await t.video("x");
  assert.equal(t.box.asides.length, 1);
  await t.answer("q", "Few words");
  await t.video("v");
  assert.equal(t.text(), "# V\n\nFew words here.\n");
  assert.deepEqual([t.box.asides.length, t.banner(), t.state.undo.length], [0, "", 1], "the answer is there with its Undo, and nothing is asked");
});

test("a video picked again whose script changed elsewhere opens from its file, and offers the agent's words from the kept copy", async () => {
  const w = browser(VIDEOS), t = tabWithAgent(w);
  await t.video("v");
  askTaken(t);
  await t.video("x");
  w.files.set("v:script", "# V\n\nSome words of theirs.\n");
  await t.answer("q", "Few words");
  await t.video("v");
  assert.equal(t.text(), "# V\n\nSome words of theirs.\n");
  assert.equal(t.box.asides.length, 0);
  assert.match(t.banner(), /^Unsaved changes from/);
  await t.click("Restore");
  assert.equal(t.text(), "# V\n\nFew words here.\n");
});

test("a new Studio script left before its first save opens again as it was, and its first save makes the file", async () => {
  const w = browser({ "x:script": "# X\n" }), t = tabWithAgent(w);
  await t.video("new");
  t.state.asks.push({ id: "q", scope: "selection", action: "shorter", status: "taken", blockId: t.state.doc.blocks[0].id, start: 0, end: 3, quote: "new" });
  await t.video("x");
  assert.equal(t.box.asides.length, 1);
  await t.video("new");
  assert.deepEqual([t.text(), t.box.asides.length, t.state.asks.length], ["# new\n\n", 0, 1]);
  t.type("# new\n\nMine.\n");
  await t.save();
  assert.deepEqual([w.files.get("new:script"), t.banner()], ["# new\n\nMine.\n", ""]);
});

test("of two quick Studio picks only the last one opens, also when the first waits for its kept copy", async () => {
  const w = browser({ ...VIDEOS, "z:script": "# Z\n" }), t = tabWithAgent(w);
  await t.video("v");
  askTaken(t);
  await t.video("x");
  let go;
  t.box.asides[0].writes = new Promise((r) => { go = r; });
  t.video("v"); // waits for the kept copy's own write
  await settle();
  assert.equal(t.state.handle.videoId, "x");
  await t.helper.onVideoSelect({ id: "x" }); // back to the open one: the newest pick
  go();
  await settle();
  assert.equal(t.state.handle.videoId, "x");
  assert.deepEqual([t.box.asides.length, t.box.asides[0].opening], [1, undefined], "the kept copy still takes its answer");
});

test("an agent's answer in a video the person left goes into its prompter file too (missed item)", async () => {
  const w = browser(VIDEOS), t = tabWithAgent(w);
  await t.video("v");
  t.type("# V\n\nSome words here!\n");
  await t.save();
  assert.equal(w.files.get("v:prompter"), Doc.exportPrompter(Doc.parse(w.files.get("v:script"))));
  askTaken(t);
  await t.video("x");
  await t.answer("q", "Few words");
  assert.equal(w.files.get("v:script"), "# V\n\nFew words here!\n");
  assert.equal(w.files.get("v:prompter"), Doc.exportPrompter(Doc.parse(w.files.get("v:script"))), "the prompter reads the same words");
  assert.equal(w.files.has("x:prompter"), false);
});

test("a prompter file changed by hand stays as it is, and the person is told nothing", async () => {
  const w = browser({ ...VIDEOS, "v:prompter": "Cues by hand" }), t = tabWithAgent(w);
  await t.video("v");
  askTaken(t);
  await t.video("x");
  await t.answer("q", "Few words");
  assert.deepEqual([w.files.get("v:prompter"), t.banner(), missed(t).length], ["Cues by hand", "", 0]);
});

test("a prompter file that can't be written shows, for the open script and for one the person left, until a save writes it", async () => {
  const w = browser(VIDEOS), t = tabWithAgent(w);
  await t.video("v");
  t.type("# V\n\nSome words here!\n");
  await t.save();
  askTaken(t);
  await t.video("x");
  w.locked = "prompter";
  await t.answer("q", "Few words");
  assert.equal(w.files.get("v:script"), "# V\n\nFew words here!\n", "the script itself is saved");
  assert.equal(t.banner(), "Not saved: the prompter file of v");
  await t.click("Open it");
  assert.equal(t.state.handle.videoId, "v");
  assert.equal(missed(t).includes("v"), true, "the save state says Not saved");
  w.locked = "";
  await t.saving.save();
  await settle();
  assert.equal(w.files.get("v:prompter"), Doc.exportPrompter(Doc.parse(w.files.get("v:script"))));
  assert.equal(missed(t).length, 0);
});

// The demo's words arrive when the test lets them.
function slowDemo(t) {
  let arrive;
  Object.assign(t.box, { SAMPLE: { url: "/demo", name: "demo.md" }, fetch: () => new Promise((r) => { arrive = (ok = true) => r({ ok, statusText: "gone", text: async () => "# Demo\n" }); }) });
  return (ok) => { arrive(ok); return settle(); };
}
test("a demo that arrives late leaves the script the person opened meanwhile alone (SCRIPT-EDITOR-11)", async () => {
  for (const ok of [true, false]) {
    const w = browser({ f: "# F\n" }), t = w.tab(), arrive = slowDemo(t);
    t.box.openSample();
    await t.open(t.file("f"));
    await arrive(ok);
    assert.deepEqual([t.text(), t.banner()], ["# F\n", ""], ok ? "it stays open" : "and hears nothing of a demo that failed");
  }
});

test("a video the Studio opens by itself does not cancel the demo the person clicked", async () => {
  const w = browser(VIDEOS), t = w.tab(), arrive = slowDemo(t);
  t.box.openSample();
  await t.helper.onHelperReady({ activeId: "v", videos: [{ id: "v" }] });
  await settle();
  await arrive();
  assert.deepEqual([t.text(), t.banner()], ["# Demo\n", ""]);
});

test("a demo asked for after a slow file still opens, and one asked for before it does not", async () => {
  for (const demoLast of [true, false]) {
    const w = browser({ f: "# F\n" }), t = w.tab(), arrive = slowDemo(t), file = t.file("f"), read = file.getFile;
    let go;
    file.getFile = async () => { await new Promise((r) => { go = r; }); return read(); };
    const steps = [() => { t.box.openHandle(file); }, () => { t.box.openSample(); }];
    for (const step of demoLast ? steps : steps.reverse()) { step(); await settle(); }
    go();
    await settle();
    await arrive();
    assert.equal(t.text(), demoLast ? "# Demo\n" : "# F\n");
  }
});

test("leaving untouched new scripts adds nothing to the menu or Deleted scripts and keeps older blanks", async () => {
  const prior = { "untitled-script.md": "# Untitled script\n\n\n", "old.md": "", "other.md": "# Keep this\n" };
  const w = browser(prior), deleted = [], t = w.tab();
  Object.assign(t.box, {
    browserSaving: true,
    nameTaken: async () => n => w.files.has(n),
    createBrowserScript: async (name, text) => {
      w.files.set(name, text);
      return { handle: t.script(name), modified: w.now };
    },
  });
  t.box.copies.discard = async name => { deleted.push(name); w.files.delete(name); return true; };
  for (const name of Object.keys(prior)) {
    await t.box.newScript();
    assert.equal(t.state.name, "untitled-script-2.md");
    t.hide();
    await t.open(t.script(name));
    assert.equal(t.text(), prior[name]);
    assert.deepEqual(deleted, []);
    assert.deepEqual(Object.fromEntries(w.files), prior);
    assert.deepEqual(w.words(), []);
  }
});

test("a double click on New script opens one blank and the first edit creates one file (SCRIPT-EDITOR-13)", async () => {
  const w = browser(), tries = [];
  w.browser = {
    name: async () => "first.md",
    create: async (name, text) => {
      tries.push(name);
      w.files.set(name, text);
      return { handle: t.script(name), modified: w.now };
    },
  };
  w.renamed = (_, __, { place }) => place();
  const t = w.tab();
  t.box.browserSaving = true;
  await Promise.all([t.box.newScript(), t.box.newScript()]);
  assert.equal(t.box.opens, 1);
  assert.equal(t.state.handle, null);
  assert.deepEqual(tries, []);
  t.type("# First\n");
  await t.box.newScript();
  assert.deepEqual(tries, ["first.md"]);
  assert.equal(w.files.get("first.md"), "# First\n");
  assert.equal(t.box.opens, 2);
  assert.equal(t.state.handle, null);
});

for (const detail of ["an ask", "a B-roll link"]) {
  test("New script saves the previous script with only " + detail + " before opening another", async () => {
    const w = browser();
    w.browser = {
      name: async n => n,
      create: async (name, text) => { w.files.set(name, text); return { handle: t.script(name), modified: w.now }; },
    };
    w.renamed = (_, __, { place }) => place();
    const t = w.tab();
    t.box.browserSaving = true;
    await t.box.newScript();
    const key = t.box.scriptKey(), text = t.text();
    if (detail === "an ask") t.state.asks.push(Doc.makeAsk(t.state.doc, { scope: "script", action: "voice", by: { id: "me" } }));
    else t.box.brollLink = () => t.box.scriptKey() === key ? { name: "shots.md" } : null;
    await t.box.newScript();
    assert.equal(w.files.get("untitled-script.md"), text);
    assert.notEqual(t.box.scriptKey(), key);
    assert.equal(t.state.asks.length, 0);
    assert.equal(t.state.handle, null);
  });
}

for (const fails of [false, true]) {
  test("the agent opens a script before the first auto-save and the save " + (fails ? "fails" : "succeeds"), async () => {
    const w = browser();
    let attempts = 0;
    async function create(name, text) {
      attempts++;
      if (fails) throw Error("Full");
      w.files.set(name, text);
      return { handle: t.script(name), modified: w.now };
    }
    w.browser = { name: async () => "agent-words.md", create };
    w.renamed = (_, __, { place }) => place();
    const t = w.tab();
    Object.assign(t.box, { browserSaving: true, createBrowserScript: create });
    await t.box.newScript();
    t.type("# Agent words\n");
    const next = { markdown: "# Next\n" };
    const result = await t.box.openScript(next);
    if (fails) {
      assert.equal(t.state.saveError, "Full");
      assert.match(result.error, /not saved yet/);
      assert.match((await t.box.openScript(next)).error, /not saved yet/);
      assert.equal(t.text(), "# Agent words\n");
      assert.equal(w.files.size, 0);
      assert.equal(attempts, 1);
    } else {
      assert.equal(result.error, undefined);
      assert.equal(w.files.get("agent-words.md"), "# Agent words\n");
      assert.equal(w.files.get("next.md"), next.markdown);
      assert.equal(t.text(), next.markdown);
    }
  });
}

for (const path of ["recent", "permission", "link"]) for (const fails of [false, true]) {
  test("the first save " + (fails ? "fails" : "succeeds") + " while opening " + ({ recent: "a recent script", permission: "a file with permission", link: "a script link" })[path], async () => {
    const w = browser({ "next.md": "# Next\n" });
    w.browser = {
      name: async n => n,
      create: async (name, text) => {
        if (fails) throw Error("Full");
        w.files.set(name, text);
        return { handle: t.script(name), modified: w.now };
      },
    };
    w.renamed = (_, __, { place }) => place();
    const t = w.tab(), target = t.script("next.md");
    Object.assign(t.box, {
      browserSaving: true,
      recentScripts: async () => [{ name: target.name, handle: target, browser: true }],
      permitted: async (_, ask) => ask || path !== "permission",
      createBrowserScript: w.browser.create,
    });
    await t.box.newScript();
    t.type("# My words\n");
    if (path === "link") {
      Object.assign(t.box, {
        roomLink: null, parseLink: () => null, readNewLink, history: { replaceState() {} },
        location: { hash: "#new=" + Buffer.from("# From link\n").toString("base64url"), pathname: "/", search: "" },
      });
      vm.runInContext(source("openNewLink"), t.box);
      t.box.openNewLink();
      await settle();
    } else {
      const result = await t.box.openScript({ name: target.name }, { name: "Agent" });
      if (path === "permission") await t.click("Open");
      else if (fails) assert.match(result.error, /not saved yet/);
      else assert.match(result.result, /^Opened next.md/);
    }
    assert.equal(t.box.askingToOpen, null);
    if (fails) {
      assert.equal(t.text(), "# My words\n");
      assert.match(t.banner(), /not saved yet. Full/);
      if (path === "link") {
        w.full = true;
        t.type("# More words\n");
        t.box.openNewLink();
        await settle();
        assert.equal(t.text(), "# More words\n");
        assert.match(t.banner(), /can't keep the unsaved words here/);
      }
      assert.deepEqual(t.choices(), ["Save as a file"]);
      assert.match((await t.box.openScript({ name: target.name })).error, /not saved yet/);
    } else {
      assert.equal(w.files.get("untitled-script.md"), "# My words\n");
      assert.equal(t.text(), path === "link" ? "# From link\n" : "# Next\n");
    }
  });
}

for (const failure of ["blocked storage", "a partial first save", "a partial first save with no draft space"]) {
  test(failure + " keeps the edit and the option to save as a file", async () => {
    const blocked = failure === "blocked storage";
    const w = browser({ f: "# Other\n" });
    let attempts = 0;
    w.full = failure !== "a partial first save";
    w.browser = {
      name: async n => n,
      create: async () => { attempts++; throw Object.assign(Error("The disk is full."), { created: true }); },
    };
    const t = w.tab();
    Object.assign(t.box, { browserSaving: true });
    if (blocked) t.box.scriptsDir = async () => { throw Error("Blocked"); };
    await t.box.newScript();
    t.type("# My words\n");
    for (let i = 0; i < 2; i++) {
      await t.open(t.file("f"));
      assert.equal(t.text(), "# My words\n");
      assert.equal(t.banner(), w.full
        ? "Couldn't open script.md: this browser can't keep the unsaved words here"
        : "Couldn't open script.md: untitled-script.md is not saved yet. The disk is full.");
      assert.deepEqual(w.words(), w.full ? [] : ["# My words\n"]);
      assert.deepEqual(t.choices(), ["Save as a file"]);
      assert.equal(attempts, blocked ? 0 : 1);
    }
    let exported = false;
    t.saving.saveAs = () => { exported = true; };
    await t.click("Save as a file");
    assert.ok(exported);
  });
}

test("two deferred blanks keep separate B-roll and drafts before either gets a file", async () => {
  const w = browser(), links = new Map(), tabs = [];
  for (const id of ["one", "two"]) {
    const name = id + ".md";
    w.browser = {
      name: async () => name,
      create: async (name, text) => { w.files.set(name, text); return { handle: t.script(name), modified: w.now }; },
    };
    w.renamed = (from, to, { place, clear }) => t.box.moveKeys(from, to, place, { clear });
    const t = w.tab();
    Object.assign(t.box, {
      browserSaving: true,
      idbLinkedNames: async () => [...links.keys()], readLink: async key => links.get(key),
      putLists: async (key, link) => link ? links.set(key, link) : links.delete(key),
    });
    await t.box.newScript();
    assert.equal(t.state.name, "untitled-script.md");
    tabs.push(t);
  }
  const keys = tabs.map(t => t.box.scriptKey());
  assert.notEqual(keys[0], keys[1]);
  for (const [i, id] of ["one", "two"].entries()) {
    links.set(keys[i], { name: id + "-shots.md" });
    tabs[i].type("# " + id + "\n");
    assert.equal(tabs[i].saving.drafts.all(keys[i]).length, 1);
  }
  for (const t of tabs) await t.save();
  assert.deepEqual([...links].map(([key, link]) => [key, link.name]), [["one.md", "one-shots.md"], ["two.md", "two-shots.md"]]);
  assert.deepEqual(tabs.map(t => t.box.scriptKey()), ["one.md", "two.md"]);
  assert.deepEqual(w.words(), []);
});

test("Undo after a switch starts does not cancel the switch while the first save runs", async () => {
  const w = browser({ f: "# Other\n" }), wait = gate();
  w.browser = {
    name: async n => n,
    create: async (name, text) => {
      await wait.pass();
      w.files.set(name, text);
      return { handle: t.script(name), modified: w.now };
    },
  };
  w.renamed = (_, __, { place }) => place();
  const t = w.tab();
  Object.assign(t.box, { browserSaving: true });
  await t.box.newScript();
  const blank = t.text();
  t.type("# Edit\n");
  const switching = t.open(t.file("f"));
  await wait.reached;
  t.type(blank);
  wait.finish();
  await switching;
  await t.saving.idle();
  assert.equal(t.text(), "# Other\n");
  assert.equal(w.files.get("untitled-script.md"), blank);
});

test("a full draft store during the first save keeps the ask until it can reopen with the file", async () => {
  const w = browser({ f: "# Other\n" });
  w.browser = {
    name: async n => n,
    create: async (name, text) => { w.files.set(name, text); return { handle: t.script(name), modified: w.now }; },
    discard: async name => w.files.delete(name),
  };
  w.renamed = (_, __, { place }) => place();
  const t = w.tab();
  Object.assign(t.box, { browserSaving: true });
  await t.box.newScript();
  const key = t.box.scriptKey();
  const ask = Doc.makeAsk(t.state.doc, { scope: "script", action: "voice", by: { id: "me" } });
  t.state.asks.push(ask);
  assert.ok(t.box.persistDraft());
  w.full = true;
  await t.open(t.file("f"));
  assert.equal(t.box.scriptKey(), key);
  assert.equal(t.saving.drafts.get(key).asks[0].id, ask.id);
  assert.equal(t.state.handle, null);
  assert.deepEqual(t.choices(), ["Save as a file"]);
  w.full = false;
  await t.saving.save();
  const file = t.state.handle;
  assert.ok(file);
  assert.equal(t.saving.drafts.get(key), null);
  await t.open(t.file("f"));
  await t.open(file);
  assert.equal(t.state.asks[0].id, ask.id);
});

for (const fails of [false, true]) {
  test("Undo back to the blank waits for the first save, then switches even when saving " + (fails ? "fails" : "succeeds"), async () => {
    const w = browser();
    let resume;
    w.browser = {
      name: async n => n,
      create: async (name, text) => {
        await new Promise(resolve => { resume = resolve; });
        if (fails) throw Error("Full");
        w.files.set(name, text);
        return { handle: t.script(name), modified: w.now };
      },
    };
    w.renamed = (_, __, { place }) => place();
    const t = w.tab();
    Object.assign(t.box, { browserSaving: true });
    await t.box.newScript();
    const blank = t.text();
    t.type("# First edit\n");
    t.saving.flush();
    await settle();
    t.type(blank);
    let ready = false;
    const leaving = t.box.wordsKept("other.md").then(ok => { ready = ok; });
    await settle();
    assert.equal(ready, false);
    resume();
    await leaving;
    assert.equal(ready, true);
    if (fails) return assert.equal(t.banner(), "");
    assert.ok(t.state.handle);
    t.saving.flush();
    await t.saving.idle();
    assert.equal(w.files.get(t.state.name), blank);
  });
}

test("a failed first B-roll transfer keeps the private draft until a manual save succeeds", async () => {
  const w = browser(), links = new Map(), name = "my-words.md";
  let attempts = 0, discarded = 0, refuse = true;
  w.browser = {
    name: async () => name,
    create: async (n, text) => { attempts++; w.files.set(n, text); return { handle: t.script(n), modified: w.now }; },
    discard: async (n, text) => { assert.equal(w.files.get(n), text); discarded++; w.files.delete(n); },
  };
  w.renamed = (from, to, { place, clear }) => t.box.moveKeys(from, to, place, { clear });
  const t = w.tab();
  Object.assign(t.box, {
    browserSaving: true,
    idbLinkedNames: async () => [...links.keys()], readLink: async key => links.get(key),
    putLists: async (key, link) => {
      if (refuse) throw Error("List not saved");
      if (link) links.set(key, link); else links.delete(key);
    },
  });
  await t.box.newScript();
  const key = t.box.scriptKey(), link = { name: "shots.md" };
  links.set(key, link);
  t.type("# My words\n");
  await t.save();
  assert.equal(t.state.saveError, "List not saved");
  assert.equal(discarded, 1);
  assert.equal(w.files.size, 0);
  assert.equal(t.saving.drafts.all(key)[0].draft.text, t.text());
  assert.equal(links.get(key), link);
  t.saving.flush();
  await t.saving.idle();
  assert.equal(attempts, 1);
  refuse = false;
  await t.saving.save();
  assert.equal(attempts, 2);
  assert.equal(w.files.get(name), t.text());
  assert.deepEqual([...links], [[name, link]]);
  assert.deepEqual(w.words(), []);
});

test("linking B-roll alone starts the first auto-save without leaving the blank", async () => {
  const w = browser();
  let fire;
  w.later = fn => { fire = fn; };
  w.browser = {
    name: async n => n,
    create: async (name, text) => { w.files.set(name, text); return { handle: t.script(name), modified: w.now }; },
  };
  w.renamed = (_, __, { place }) => place();
  const t = w.tab();
  Object.assign(t.box, { browserSaving: true, $$: () => [], renderFolderNote() {} });
  await t.box.newScript();
  t.box.brollLink = () => ({ name: "shots.md" });
  vm.runInContext(source("brollChanged"), t.box);
  t.box.brollChanged();
  await fire();
  assert.equal(w.files.get("untitled-script.md"), t.text());
  assert.equal(t.state.inBrowser, true);
});

for (const edit of ["words", "an ask", "a B-roll link"]) {
  test("a blank waiting for a file keeps " + edit + " on screen until the first save succeeds", async () => {
    const w = browser({ f: "# Other\n" });
    w.browser = {
      name: async n => n,
      create: async (name, text) => {
        if (w.off) throw Error("Full");
        w.files.set(name, text);
        return { handle: t.script(name), modified: w.now };
      },
    };
    w.renamed = (_, __, { place }) => place();
    const t = w.tab();
    Object.assign(t.box, { asides: [], browserSaving: true });
    await t.box.newScript();
    const blank = t.state.doc, events = tabEvents(t);
    assert.equal(t.state.handle, null);
    assert.equal(events.warns(), false);
    w.off = true;
    if (edit === "words") t.type("# My words\n");
    if (edit === "an ask") t.state.asks.push(Doc.makeAsk(blank, { scope: "script", action: "voice", by: { id: "me" } }));
    if (edit === "a B-roll link") t.box.brollLink = () => ({ name: "shots.md" });
    const text = t.text();
    await t.open(t.file("f"));
    assert.equal(t.text(), text);
    assert.equal(t.state.saveError, "Full");
    assert.match(t.banner(), /^Couldn't open script\.md/);
    assert.deepEqual(t.choices(), ["Save as a file"]);
    assert.equal(events.warns(), true);
    await t.saving.idle();
    w.off = false;
    await t.open(t.file("f"));
    assert.equal(w.files.get("untitled-script.md"), text);
    assert.equal(t.text(), "# Other\n");
  });
}

for (const detail of ["ask", "B-roll link"]) {
  test("a download after a failed first save lets you switch and keeps the " + detail, async () => {
    const w = browser({ f: "# Other\n" }), downloads = [], links = new Map();
    w.download = (text, name) => downloads.push({ text, name });
    w.browser = {
      name: async n => n,
      create: async () => { throw Error("Full"); },
    };
    const t = w.tab();
    Object.assign(t.box, {
      browserSaving: true,
      brollLink: () => links.get(t.box.scriptKey()) ?? null,
    });
    await t.box.newScript();
    const key = t.box.scriptKey(), name = t.state.name, text = t.text();
    if (detail === "ask") t.state.asks.push(Doc.makeAsk(t.state.doc, { scope: "script", action: "voice", by: { id: "me" } }));
    else links.set(key, { name: "shots.md" });
    await t.open(t.file("f"));
    assert.deepEqual(t.choices(), ["Save as a file"]);
    const before = t.saving.drafts.all(key)[0].draft;
    await t.click("Save as a file");
    assert.deepEqual(downloads, [{ text, name }]);
    await t.open(t.file("f"));
    assert.equal(t.text(), "# Other\n");
    const kept = t.saving.drafts.all(key)[0].draft;
    assert.equal(kept.text, text);
    if (detail === "ask") assert.equal(kept.asks[0].id, before.asks[0].id);
    else assert.equal(links.get(key)?.name, "shots.md");
  });
}

test("typing after a download needs a fresh save before switching", async () => {
  const w = browser({ f: "# Other\n" }), downloads = [];
  w.download = text => downloads.push(text);
  w.browser = { name: async n => n, create: async () => { throw Error("Full"); } };
  const t = w.tab();
  Object.assign(t.box, { browserSaving: true });
  await t.box.newScript();
  for (const words of ["First", "Second"]) {
    t.type("# " + words + "\n");
    if (words === "Second") assert.equal(t.box.openBlockers().unsaved, true);
    await t.open(t.file("f"));
    assert.equal(t.text(), "# " + words + "\n");
    await t.click("Save as a file");
  }
  await t.open(t.file("f"));
  assert.equal(t.text(), "# Other\n");
  assert.deepEqual(downloads, ["# First\n", "# Second\n"]);
});

test("a new script's first save takes the next free name when another tab takes the first one", async () => {
  const w = browser(), taken = new Set();
  w.browser = {
    name: async () => Doc.scriptFileName("", t.state.doc, n => taken.has(n)),
    create: async (name, text) => {
      if (name === "untitled-script.md") { taken.add(name); throw Object.assign(new Error("taken"), { taken: true }); }
      w.files.set(name, text);
      return { handle: t.script(name), modified: w.now };
    },
  };
  w.renamed = (_, __, { place }) => place();
  const t = w.tab();
  t.box.browserSaving = true;
  await t.box.newScript();
  t.type(t.text() + "Typed here.\n");
  await t.save();
  assert.equal(t.state.handle?.name, "untitled-script-2.md");
  assert.equal(w.files.get(t.state.name), t.text());
});

test("a script opened while New script checks the folder stays open", async () => {
  const w = browser({ f: "# F\n" }), t = w.tab(), folder = gate();
  t.box.browserSaving = true;
  t.box.scriptsDir = () => folder.pass();
  const making = t.box.newScript();
  await folder.reached;
  await t.open(t.file("f"));
  folder.finish();
  await making;
  assert.equal(t.text(), "# F\n");
  assert.equal(w.files.size, 1);
});

/* ---------- One rule for opening: the script asked for last is the one on screen (TOOLS-657) ---------- */

// Something slow that the test lets finish, or fail. `reached`: it is being waited for.
function gate() {
  let end, here;
  const over = new Promise((r) => { end = r; }), reached = new Promise((r) => { here = r; });
  return { reached, finish: (ok = true) => end(ok), async pass() { here(); if (!(await over)) throw new Error("it can't be read"); } };
}
const soon = (p) => Promise.race([p, settle()]); // what was asked for, or as long as a test waits
// A tab with every way to open a script. A script "# a" is open with words typed in it, unless `empty`.
async function tabForOpening(w, empty) {
  const t = tabWithAgent(w), { box } = t;
  let next = null, lookup = null; // the gate of what is asked for now, and of the agent's next look at the recent scripts
  t.forgotten = [];
  Object.assign(box, {
    browserSaving: true, canPick: true, FILE_TYPES: [], window: { showOpenFilePicker: async () => [box.picked] }, permitted: async (h, ask) => ask || !h.locked,
    recentScripts: async () => { const found = [box.picked].filter(Boolean).map((handle) => ({ name: handle.name, handle })), g = lookup; lookup = null; await g?.pass(); return found; }, replaced: null, showReplaced: () => {}, putScript: (doc) => { t.state.doc = doc; },
    scriptsDir: () => next.pass(), nameTaken: async () => (n) => w.files.has(n), SAMPLE: { url: "/demo", name: "demo.md" }, fetch: async () => { await next.pass(); return { ok: true, text: async () => "# Demo\n" }; },
    forget: async (h) => { t.forgotten.push(h.name); },
    copies: { open: async () => {}, discard: async (name) => w.files.delete(name), rename: async () => false },
    createBrowserScript: async (name, text) => { await next.pass(); w.files.set(name, text); return { handle: t.script(name), modified: 1 }; },
  });
  vm.runInContext(["openFile", "openField", "openRecent", "reopen", "setScript"].map(source).join("\n"), box);
  // A fresh handle each time, as the picker, the list and the store give one; only the read asked for now is slow.
  t.handle = (id, slow = next) => { const f = t.file(id, `${id}.md`), read = f.getFile; f.getFile = async () => { const g = slow; slow = null; await g?.pass(); return read(); }; return f; };
  w.reading = async (video, role) => { const g = role === "script" && next?.video === video && next; if (g) { g.video = null; await g.pass(); } };
  // The agent works in script "b", so it is kept aside; "a" is the open one.
  if (!empty) {
    await t.open(t.handle("b", null));
    t.state.asks.push({ id: "q", scope: "selection", action: "shorter", status: "taken", takenAt: new Date(1000).toISOString(), blockId: t.state.doc.blocks[0].id, start: 0, end: 1, quote: "b" });
    await t.open(t.handle("a", null));
    assert.equal(t.box.asides.length, w.files.has("b") ? 1 : 0);
    t.type("# a\n\nTyped here.\n");
  }
  const aside = t.box.asides[0];
  return Object.assign(t, { aside, on: (g) => { next = g; if (aside && g) aside.handle.getFile = t.handle("b").getFile; }, slowLookup: (g) => { lookup = g; next = null; } });
}
// Every way to open a script: what the person, their agent or the Studio does, for the file or video `id`, and the
// text it shows. `needs`: only from an open script, or only from the start screen; `unsaved`: when its file can't be
// made it opens all the same, not saved yet. A new way goes on this list.
const WAYS = {
  "the file picker": { do: (t, id) => { t.box.picked = t.handle(id); return t.box.openFile(); } },
  "the file field": { do: (t, id, g) => t.box.openField({ name: `${id}.md`, lastModified: 1, text: async () => { await g.pass(); return `# ${id}\n`; } }) },
  "a recent script": { do: (t, id) => t.box.openRecent(t.handle(id)) },
  "Reopen on the start screen": { needs: "empty", do: (t, id) => { t.box.lastHandle = t.handle(id); return t.box.reopen(); } },
  "Open that version": { needs: "script", text: () => "# a\n", do: (t, id, g) => { t.state.handle = t.handle("a"); return t.box.reloadFromDisk(); } },
  "the demo": { text: () => "# Demo\n", do: (t) => t.box.openSample() },
  "New script": { unsaved: true, text: () => "# Untitled script\n\n\n", do: (t) => t.box.newScript() },
  "a script link or the agent's new script": { unsaved: true, do: (t, id) => t.box.openScript({ markdown: `# ${id}\n` }, { name: "Claude" }) },
  "the agent's open_script": { do: (t, id) => { t.box.picked = t.handle(id); return t.box.openScript({ name: `${id}.md` }, { name: "Claude" }); } },
  // Until its script is found it overtakes nothing, so what was asked for before may still open, or say that it can't.
  "the agent's open_script, found slowly": { claimsLate: true, do: (t, id, g) => { t.on(null); t.box.picked = t.handle(id); t.slowLookup(g); return t.box.openScript({ name: `${id}.md` }, { name: "Claude" }); } },
  "Open on the agent's question": { needs: "script", async before(t, id) { t.box.picked = Object.assign(t.handle(id), { locked: true }); return t.box.openScript({ name: `${id}.md` }, { name: "Claude" }); }, do: (t) => t.click("Open") },
  "the agent's set_script": { needs: "script", quick: true, text: () => "# Put in\n", do: async (t) => { t.box.setScript("# Put in\n", { name: "Claude" }); } },
  "a Studio pick": { video: true, do: (t, id) => t.helper.onVideoSelect({ id }) },
  "the Studio by itself": { needs: "empty", video: true, byItself: true, do: (t, id) => t.helper.onHelperReady({ activeId: id, videos: [{ id }] }) },
};
const oneCopy = async (t) => {
  const all = [t.state.handle, ...t.box.asides.map((s) => s.handle)].filter(Boolean);
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) if (await t.box.sameFile(a, b)) return false;
  return true;
};
for (const [first, one] of Object.entries(WAYS)) {
  test(`asked for last, on screen: ${first}, slow, and then every other way`, async () => {
    const wrong = [], runs = []; // every run has a browser of its own: they go side by side
    for (const [second, two] of Object.entries(WAYS)) {
      const needs = [one.needs, two.needs];
      if ((needs.includes("empty") && needs.includes("script")) || (one.byItself && two.byItself) || (first === "New script" && second === first)) continue; // a double click on New script has its own test
      for (const how of ["the first ends last", "the first ends first", "the first fails last", "the first fails first"]) {
        if (one.quick && how !== "the first ends first") continue;
        runs.push((async () => {
          const empty = needs.includes("empty") || one.byItself || two.byItself;
          const w = browser({ a: "# a\n", b: "# b\n", c: "# c\n", "b:script": "# b\n", "c:script": "# c\n" }), t = await tabForOpening(w, empty), g1 = gate(), g2 = gate();
          const says = [], say = (bad) => wrong.push(`${second} (${how}): ${bad}`);
          const start = async (way, id, g) => { g.video = way.video && id; t.on(null); const no = await way.before?.(t, id); if (no?.error) return [Promise.resolve(no)]; t.on(g); if (way.before) t.box.picked.getFile = t.handle(id).getFile; const p = Promise.resolve(way.do(t, id, g)).catch((e) => ({ threw: e })); await soon(Promise.race([g.reached, p])); return [p]; }; // in a list: it is not waited for here
          const [p1] = await start(one, "b", g1), before = t.state.doc && t.text();
          const [p2] = await start(two, "c", g2);
          const marked = t.aside?.opening != null && t.box.isOpening(t.aside);
          const refused = /waiting for the person/.test((await Promise.race([p2, null]))?.error ?? "");
          const fails = how.includes("fails") && !one.unsaved, order = how.endsWith("last") ? [[g2, p2, true], [g1, p1, !how.includes("fails")]] : [[g1, p1, !how.includes("fails")], [g2, p2, true]];
          // Nobody asked for what the Studio opens by itself, so it never takes the place of what was asked for.
          const last = !refused && !two.byItself, winner = last || (fails && one.claimsLate && !refused) ? [two, "c"] : fails ? null : [one, "b"]; // an open_script that found nothing asked for nothing
          const want = winner ? (winner[0].text?.() ?? `# ${winner[1]}\n`) : before;
          for (const [g, p, ok] of order) {
            g.finish(ok);
            await soon(p);
            says.push(t.banner());
            if (g === g2 && last && t.text() !== want) say(`shows ${JSON.stringify(t.state.doc && t.text())} once it is there`);
          }
          await settle();
          if ((t.state.doc ? t.text() : null) !== want) say(`shows ${JSON.stringify(t.state.doc && t.text())}`);
          if (!(await oneCopy(t))) say("two copies of one script");
          // What the ways share: the recent list, the scripts kept aside and their marks, the warnings, the Studio's video.
          const opened = winner && t.state.handle, wasB = winner?.[1] === "b" && opened && !isHelperHandle(opened) && opened.id === "b";
          if (last && marked && !two.claimsLate) say("the script kept aside still takes no answer");
          if (t.aside?.opening != null || t.box.asides.some((s) => s.opening != null)) say("a script kept aside stays marked as opening");
          if (t.aside && t.box.asides.filter((s) => s.handle.id === "b").length !== (wasB ? 0 : 1)) say("the script the agent works in is not kept aside once");
          if (t.forgotten.some((name) => !name.startsWith("untitled"))) say(`taken off the recent list: ${t.forgotten}`);
          if (missed(t).length) say("a prompter warning");
          if (last && t.banner() && !(second === "Open that version" && t.banner().startsWith("Unsaved changes"))) say(`the line says ${t.banner()}`);
          if (isHelperHandle(opened) && opened.videoId !== winner[1]) say(`the Studio's video is ${opened.videoId}`);
          if (last && !two.claimsLate && says.some((x) => x.startsWith("Couldn't open"))) say(`says ${says}`);
          const kept = JSON.stringify([...w.files.values(), ...w.words(), t.state.doc && t.text()]);
          if (!empty && !one.quick && !two.quick && !kept.includes("Typed here.")) say("the typed words are gone");
          if (first.startsWith("a script link") && !fails && !kept.includes("# b\\n")) say("the link's words are gone");
          if (first === "New script" && last && [...w.files.keys()].some((k) => k.startsWith("untitled"))) say("the empty new script stays behind");
        })());
      }
    }
    await Promise.all(runs);
    assert.deepEqual(wrong, []);
  });
}

test("asked for twice, by two ways: a script kept aside for the agent opens once, with its asks", async () => {
  const again = Object.entries(WAYS).filter(([name]) => /picker|recent|open_script|question/.test(name));
  for (const [first, one] of again) for (const [second, two] of again) for (const swap of [false, true]) {
    const w = browser({ a: "# a\n", b: "# b\n\nSome words here.\n" }), t = await tabForOpening(w, false), gates = [gate(), gate()], label = `${first}, then ${second}`;
    await t.open(t.handle("b", null));
    t.state.asks = [];
    askTaken(t);
    await t.open(t.handle("a", null));
    assert.equal(t.box.asides.length, 1);
    const kept = t.box.asides[0].handle, read = kept.getFile, waits = [...gates];
    kept.getFile = async () => { await waits.shift()?.pass(); return read(); };
    const asked = [];
    for (const [i, way] of [one, two].entries()) {
      await way.before?.(t, "b");
      if (/waiting/.test(t.box.busyChoice()) && !way.before) { asked.push(null); continue; } // the agent is refused meanwhile
      t.on(null);
      asked.push(way.do(t, "b", gates[i]));
      await settle();
    }
    for (const g of swap ? [...gates].reverse() : gates) { g.finish(); await settle(); }
    assert.equal(t.text(), "# b\n\nSome words here.\n", label);
    assert.deepEqual([t.box.asides.length, t.state.asks.map((a) => a.id).join()], [0, "q"], label);
  }
});

test("a read that never ends blocks no later script, and says it could not open after a while", async () => {
  const w = browser({ ...VIDEOS, f: "# F\n" }), t = tabWithAgent(w), late = [];
  t.box.setTimeout = (fn, ms) => { if (ms >= 5000) late.push(fn); };
  w.reading = (video, role) => (video === "v" && role === "script" ? new Promise(() => {}) : null);
  t.helper.onVideoSelect({ id: "v" });
  await settle();
  await soon(t.open(t.file("f")));
  assert.equal(t.text(), "# F\n");
  late.splice(0).forEach((fn) => fn());
  await settle();
  assert.equal(t.banner(), "", "nobody waits for that video any more");
  t.helper.onVideoSelect({ id: "v", video: { id: "v", title: "Video" } });
  await settle();
  late.splice(0).forEach((fn) => fn());
  await settle();
  assert.deepEqual([t.text(), t.banner()], ["# F\n", "Couldn't open Video"]);
});

test("Reopen keeps offering a script that was only overtaken by another one", async () => {
  const w = browser({ b: "# b\n", c: "# c\n" }), t = await tabForOpening(w, true), g = gate();
  t.on(g);
  t.box.lastHandle = t.handle("b");
  const p = t.box.reopen();
  await g.reached;
  await soon(t.open(t.handle("c", null)));
  g.finish();
  await soon(p);
  await settle();
  assert.deepEqual([t.text(), t.forgotten], ["# c\n", []]);
});

test("Reopen keeps offering a script whose file is only slow to answer", async () => {
  const w = browser({ b: "# b\n" }), t = await tabForOpening(w, true), late = [];
  t.box.setTimeout = (fn) => { late.push(fn); };
  t.box.lastHandle = { ...t.handle("b"), getFile: () => new Promise(() => {}) };
  t.box.reopen();
  for (let i = 0; i < 2; i++) { await settle(); late.splice(0).forEach((fn) => fn()); }
  await settle();
  assert.deepEqual(t.forgotten, []);
  t.box.lastHandle.getFile = async () => { throw new Error("moved"); };
  await t.box.reopen();
  assert.deepEqual(t.forgotten, ["b.md"]);
});

test("an open_script that opens nothing leaves the script the person asked for alone", async () => {
  const w = browser({ a: "# a\n", b: "# b\n", c: "# c\n" });
  for (const [name, says] of [["other.md", /No recent script/], ["c.md", /needs the person's OK/]]) {
    const t = await tabForOpening(w, false), g = gate();
    t.on(g);
    const p = t.box.openRecent(t.handle("b"));
    await g.reached;
    t.box.picked = Object.assign(t.handle("c", null), { locked: true });
    const { error, result } = await t.box.openScript({ name }, { name: "Claude" });
    assert.match(error ?? result, says);
    g.finish();
    await p;
    assert.equal(t.text(), "# b\n", name);
  }
});

test("staying is asking too: New script, clicked in a new script still as it came, keeps it open", async () => {
  const w = browser({ b: "# b\n" }), t = await tabForOpening(w, true), quick = gate(), g = gate();
  quick.finish();
  t.on(quick);
  await t.box.newScript();
  t.on(g);
  const p = t.box.openRecent(t.handle("b"));
  await g.reached;
  await t.box.newScript();
  g.finish();
  await p;
  assert.equal(t.text(), t.state.blank);
});

test("a script kept aside still opens when the save made as it was left takes longer than a read may", async () => {
  const w = browser({ a: "# a\n", b: "# b\n\nSome words here.\n" }), t = await tabForOpening(w, false), late = [];
  await t.open(t.handle("b", null));
  askTaken(t);
  await t.open(t.handle("a", null));
  let saved;
  t.box.asides[0].writes = new Promise((r) => { saved = r; });
  t.box.setTimeout = (fn) => { late.push(fn); };
  const p = t.open(t.handle("b", null));
  await settle();
  late.splice(0).forEach((fn) => fn());
  await settle();
  assert.equal(t.banner(), "");
  saved();
  await p;
  assert.equal(t.text(), "# b\n\nSome words here.\n");
});

test("Reopen keeps offering a script when another one was opened during its second look at the file", async () => {
  const w = browser({ b: "# b\n", c: "# c\n" }), t = await tabForOpening(w, true), second = gate();
  let reads = 0;
  t.box.lastHandle = { ...t.handle("b"), getFile: async () => { if (reads++) await second.pass(); throw new Error("no answer"); } };
  const p = t.box.reopen();
  await second.reached;
  await t.open(t.handle("c", null));
  second.finish(false);
  await p;
  assert.deepEqual([t.text(), t.forgotten], ["# c\n", []]);
});

test("a script kept aside takes its agent's answer from the moment another script is asked for", async () => {
  const w = browser({ a: "# a\n", b: "# b\n", c: "# c\n" }), t = await tabForOpening(w, false), g = gate();
  t.on(g);
  const p = t.box.openRecent(t.handle("b"));
  await g.reached;
  assert.ok(t.aside.opening != null, "while it opens it takes none");
  vm.runInContext(source("handleCall"), t.box);
  t.box.WebSocket = { OPEN: 1 };
  let reply;
  t.box.handleCall({ id: 1, tool: "answer_ask", args: { askId: t.aside.asks[0].id } },
    { readyState: 1, send: message => { reply = JSON.parse(message); } });
  assert.match(reply.error, /is opening now/, "the agent sees that the script is opening");
  await t.open(t.handle("c", null));
  assert.equal(t.box.isOpening(t.aside), false);
  g.finish();
  await p;
  assert.deepEqual([t.text(), t.box.asides.map((s) => s.handle.id), t.aside.opening], ["# c\n", ["b"], undefined]);
});

test("the agent's open_script requests keep the order they were asked in, and a question on screen stays", async () => {
  const w = browser({ a: "# a\n", b: "# b\n", c: "# c\n" });
  // Which of the two needs the person's OK: none, the first, the last or both.
  for (const locked of ["", "b", "c", "bc"]) for (const firstEnds of [true, false]) {
    const t = await tabForOpening(w, false), g1 = gate(), g2 = gate(), ask = (id, g) => { t.box.picked = Object.assign(t.handle(id, null), { locked: locked.includes(id) }); t.slowLookup(g); return t.box.openScript({ name: `${id}.md` }, { name: "Claude" }); };
    const first = ask("b", g1), last = ask("c", g2), waits = locked.includes("c");
    for (const g of firstEnds ? [g1, g2] : [g2, g1]) { g.finish(); await settle(); }
    const said = await last, before = await first, label = `${locked || "none"} needs the OK, ${firstEnds ? "b" : "c"} is found first`;
    assert.match(said.result, waits ? /needs the person's OK/ : /^Opened c\.md/, label);
    assert.equal(t.text(), !waits ? "# c\n" : firstEnds && locked === "c" ? "# b\n" : "# a\n\nTyped here.\n", label);
    if (!firstEnds) assert.match(before.error, waits ? /waiting for the person/ : /Another script/, label);
    assert.deepEqual([t.banner(), t.box.askingToOpen], waits ? ["Claude wants to open c.md", "c.md"] : ["", null], label);
  }
});

const cuesOf = (text) => Doc.exportPrompter(Doc.parse(text));
// A video whose script was saved while its prompter file could not be written, then the page reloads.
async function missedThenReload(w) {
  const one = tabWithAgent(w);
  await one.video("v");
  one.type("# V\n\nFirst words.\n");
  await one.save();
  w.locked = "prompter";
  one.type("# V\n\nSecond words.\n");
  await one.save();
  await one.close();
  assert.deepEqual([w.files.get("v:script"), w.files.get("v:prompter")], ["# V\n\nSecond words.\n", cuesOf("# V\n\nFirst words.\n")]);
  return tabWithAgent(w);
}
test("a prompter file missed before a reload says Not saved again, and is written by itself as the script opens", async () => {
  const w = browser(VIDEOS), t = await missedThenReload(w);
  await t.video("v");
  assert.deepEqual(missed(t), ["v"], "still locked: Not saved shows");
  await t.video("x");
  w.locked = "";
  await t.video("v");
  assert.deepEqual([missed(t), w.files.get("v:prompter")], [[], cuesOf("# V\n\nSecond words.\n")], "nobody typed or saved");
  assert.deepEqual(missed(tabWithAgent(w)), [], "and stays written after the next reload");
});
test("a prompter file missed before a reload and changed by hand since stays as it is", async () => {
  const w = browser(VIDEOS), t = await missedThenReload(w);
  w.locked = "";
  w.files.set("v:prompter", "Cues by hand");
  await t.video("v");
  assert.deepEqual([missed(t), w.files.get("v:prompter")], [[], "Cues by hand"]);
});
test("a save made while a missed prompter file is written again has the last word", async () => {
  const w = browser(VIDEOS), t = await missedThenReload(w), g = gate();
  let retry = true;
  w.locked = "";
  w.reading = async (video, role) => { if (video === "v" && role === "prompter" && retry) { retry = false; await g.pass(); } };
  await t.video("v");
  assert.deepEqual(missed(t), ["v"], "until it is written");
  t.type("# V\n\nThird words.\n");
  t.save();
  await settle();
  g.finish();
  await settle();
  assert.deepEqual([missed(t), w.files.get("v:script"), w.files.get("v:prompter")], [[], "# V\n\nThird words.\n", cuesOf("# V\n\nThird words.\n")]);
});
