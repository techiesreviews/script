import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import vm from "node:vm";
import * as D from "../public/doc.js";
import * as B from "../public/broll.js";
import { isHelperHandle } from "../public/studio-helper.js";
import { alone, createLeftCopies, tabLocks } from "../public/saving.js";

// TOOLS-306: the B-roll part of the editor is one module (public/broll-app.js) that the app loads the first time a
// script needs it (a linked list, B-roll asks, the Storyboard, an agent's B-roll call). The page's first load carries
// none of it, and the rest of the app talks to it through createBroll's small interface.
const pub = new URL("../public/", import.meta.url);
const read = (p) => readFileSync(new URL(p, pub), "utf8");
const SCRIPT = read("samples/demo-good-script.md");
const LIST = read("samples/demo-good-script-broll.md");

// The files a browser fetches before the page can run: index.html's module scripts and everything they import
// statically (import … from, export … from, bare import). A dynamic import() is not followed.
function startupGraph() {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = read(file).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    for (const m of src.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(?:[^;()]*?\sfrom\s*)?["'](\.{1,2}\/[^"']+)["']/g)) {
      visit(new URL(m[1], new URL(file, pub)).pathname.slice(pub.pathname.length));
    }
  };
  for (const m of read("index.html").matchAll(/<script type="module" src="([^"]+)"/g)) visit(m[1]);
  return [...seen];
}

test("first load: no B-roll code is among the files the page needs to start", (t) => {
  const files = startupGraph();
  assert.ok(files.includes("app.js") && files.includes("doc.js"), files.join(", "));
  for (const f of ["broll.js", "broll-app.js"]) assert.ok(!files.includes(f), `${f} loads at startup: ${files.join(", ")}`);
  const bytes = files.reduce((n, f) => n + statSync(new URL(f, pub)).size, 0);
  const later = ["broll.js", "broll-app.js"].reduce((n, f) => n + statSync(new URL(f, pub)).size, 0);
  t.diagnostic(`startup: ${files.length} files, ${bytes} bytes; on first use: broll-app.js + broll.js, ${later} bytes`);
});

test("first load: the app loads the B-roll module with import() and checks its seam version", () => {
  const app = read("app.js");
  assert.match(app, /import\("\.\/broll-app\.js"\)/);
  assert.doesNotMatch(app, /from\s+["']\.\/broll(?:-app)?\.js["']/);
  const seam = (src) => Number(/\b(?:BROLL_)?SEAM\s*=\s*(\d+)/.exec(src)?.[1]);
  assert.ok(seam(app) >= 1);
  assert.equal(seam(read("broll-app.js")), seam(app), "app.js and broll-app.js agree on the seam version");
});

test("ask helpers the startup needs live in doc.js; broll.js passes the same functions on", () => {
  for (const name of ["spokenBlocks", "normalize", "withoutPictures", "askForAgent", "forAgent"]) {
    assert.equal(typeof D[name], "function", name);
    assert.equal(B[name], D[name], name);
  }
});

/* ---------- createBroll(host): the interface, with a stand-in page ---------- */
const stubEl = () => ({
  hidden: true, disabled: false, dataset: {}, value: "", textContent: "", innerHTML: "", title: "", children: [], firstChild: null,
  style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
  setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, contains: () => false, focus() {}, replaceChildren() {},
  insertAdjacentHTML() {}, prepend() {}, append() {}, remove() {}, closest: () => null, click() {}, requestSubmit() {},
  getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }), getClientRects: () => [],
});
function stage({ guest = false } = {}) {
  Object.assign(globalThis, {
    document: { ...stubEl(), documentElement: stubEl(), activeElement: null, createElement: stubEl },
    addEventListener() {}, removeEventListener() {},
    ResizeObserver: class { observe() {} },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    getComputedStyle: () => ({ position: "static", translate: "none" }),
    matchMedia: () => ({ matches: false }),
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
    innerHeight: 800, scrollY: 0,
  });
  globalThis.CSS ??= {};
  globalThis.CSS.escape ??= (s) => String(s);
  const els = new Map();
  const $ = (sel) => { if (!els.has(sel)) els.set(sel, stubEl()); return els.get(sel); };
  const state = { doc: D.parse(SCRIPT), name: "demo-good-script.md", guest, asks: [], handle: null, inBrowser: false };
  const calls = [];
  const note = (name) => (...args) => { calls.push(name); return args[0]; };
  const host = {
    state, ui: { view: "script", scriptY: 0 }, scriptEl: stubEl(), $, $$: () => [], h: stubEl, icon: () => "", esc: (s) => String(s),
    me: { id: "me", name: "You" }, reduced: { matches: false },
    FILE_TYPES: [], SAMPLE: { name: "demo-good-script.md" }, SAMPLE_BROLL: { url: "samples/demo-good-script-broll.md", name: "demo-good-script-broll.md" },
    isOpen: (a) => D.OPEN_STATUSES.includes(a.status), isBrollAnswer: (a) => a.status === "answered" && a.answer?.kind === "broll",
    byId: (id) => D.blockById(state.doc, id), wrapOf: () => null, baseName: () => "demo-good-script",
    emit: note("emit"), changed: note("changed"), closeAsk: note("closeAsk"), validBy: (by) => by, offerAsks: note("offerAsks"),
    renderBlock: note("renderBlock"), getCaret: () => null, renderTocDots: note("renderTocDots"), renderAgent: note("renderAgent"),
    checkpointBrollMove: () => () => {}, queueBrollHistory: (run) => run(), refreshBar: note("refreshBar"), brollChanged: note("brollChanged"), schedulePersist: note("schedulePersist"),
    hideBar: note("hideBar"), closeCard: note("closeCard"), editorJump: note("editorJump"), placeOverText: note("placeOverText"),
    positionSlash: note("positionSlash"), setView: note("setView"), scriptView: () => ({ top: 0, bottom: 800 }), personInput: note("personInput"),
    readContent: () => "", offsetIn: () => 0, agentBy: () => ({ id: "agent:test", name: "Test" }), agent: { token: "t", ws: null },
    getLinkKey: async () => null, linkedNames: async () => [], sameFile: async (a, b) => a === b, keyed: (fn) => fn(), listKey: (n) => `brollList:${n}`,
    readKept: async () => null, putLists: async () => {}, idbPut: async () => {}, permitted: async () => true, writeHandle: async () => {},
    scriptKey: () => "demo.md", quietLine: note("quietLine"),
    linkKey: (n) => `broll:${n}`, readLink: async () => null, listHeld: (name, fn) => fn(), fileHeld: (handle, fn) => fn(),
    canPick: false,
  };
  return { host, state, calls };
}
// The names createBroll takes from its host, and the keys of the host app.js builds (brollHost).
const names = (list) => list.replace(/\/\/[^\n]*/g, "").split(",").map((x) => x.trim().split(":")[0].trim()).filter(Boolean).sort();
const hostNames = () => names(/createBroll\(host\) \{[\s\S]*?const \{([\s\S]*?)\} = host;/.exec(read("broll-app.js"))[1]);
const appHostKeys = () => names(/const brollHost = \(\) => \(\{([\s\S]*?)\}\);/.exec(read("app.js"))[1].replace(/\([^()]*\)\s*=>\s*\{[^}]*\}/g, ""));

test("createBroll: app.js hands the module exactly what it takes, and the stand-in page here does too", () => {
  assert.deepEqual(appHostKeys(), hostNames());
  assert.deepEqual(Object.keys(stage().host).sort(), hostNames());
});

const API = ["adoptRoom", "agentTool", "answerBroll", "canAdd", "cardOpen", "cleanSketches", "close", "closeCard", "dropGone",
  "endDrag", "escape", "exports", "flags", "folder", "followSpan", "link", "listText", "load", "openCard", "pictureBytes", "pictureHead", "placeShots", "positionCard",
  "refreshSuggestions", "rematch", "render", "renderMarks", "renderView", "requestPlan", "requestSketches", "roomShare",
  "setFlags", "shots", "sketch", "status", "touchKept", "touched"];

test("createBroll: one small interface, and a fresh part holds no list", async () => {
  const { SEAM, createBroll } = await import("../public/broll-app.js");
  assert.equal(typeof SEAM, "number");
  const { host } = stage();
  const b = createBroll(host);
  assert.deepEqual(Object.keys(b).sort(), API);
  assert.ok(Object.isFrozen(b));
  assert.equal(b.status(), "none");
  assert.equal(b.link(), null);
  assert.deepEqual(b.shots(), []);
  assert.equal(b.flags(), null);
  assert.equal(b.canAdd(), true);
  assert.equal(b.cardOpen(), false);
  assert.deepEqual(b.roomShare(), { status: "none" });
  assert.deepEqual(b.folder(host.state.doc), { linked: false, shots: [], sketches: {} });
  b.setFlags({ B2: true });
  assert.deepEqual(b.flags(), { B2: true }, "a draft's Check flags wait for the list");
});

test("createBroll: a script's linked list is read on load, shared with guests, exported and saved to the folder", async () => {
  const { createBroll } = await import("../public/broll-app.js");
  const { host, calls } = stage();
  host.getLinkKey = async () => ({ name: "demo-good-script-broll.md", text: LIST });
  const b = createBroll(host);
  await b.load();
  assert.equal(b.status(), "ok");
  assert.equal(b.link().name, "demo-good-script-broll.md");
  assert.deepEqual(b.shots().map((s) => s.id), B.parseBroll(LIST).shots.map((s) => s.id));
  assert.ok(b.shots()[0].blockIds.length, "shots are matched to the script's lines");
  assert.ok(calls.includes("brollChanged"), "the app hears that the list changed");
  const share = b.roomShare();
  assert.equal(share.status, "ok");
  assert.equal(share.text, LIST);
  assert.equal(b.listText(), LIST);
  assert.deepEqual(b.exports().map((f) => f.name), ["demo-good-script-broll.md", "demo-good-script-storyboard.html"]);
  const folder = b.folder(host.state.doc);
  assert.equal(folder.linked, true);
  assert.equal(folder.shots.length, b.shots().length);
  assert.equal(typeof folder.broll.exportBroll, "function", "the folder writer gets the B-roll helpers from the module");
  b.close();
  assert.equal(b.status(), "none");
  assert.deepEqual(b.shots(), []);
});

test("createBroll: a guest shows the host's list and cannot add shots", async () => {
  const { createBroll } = await import("../public/broll-app.js");
  const { host } = stage({ guest: true });
  const b = createBroll(host);
  b.adoptRoom({ status: "ok", name: "Host list", text: LIST, flags: { B1: true } });
  assert.equal(b.status(), "ok");
  assert.deepEqual(b.link(), { name: "Host list", shared: true });
  assert.equal(b.shots().find((s) => s.id === "B1").check, true);
  assert.equal(b.canAdd(), false);
  b.adoptRoom({ status: "none" });
  assert.equal(b.status(), "none");
});

test("createBroll: sketches in asks are cleaned where they come in, also the ones already there when it loads", async () => {
  const { createBroll } = await import("../public/broll-app.js");
  const { host, state } = stage();
  const bad = '<svg><script>alert(1)</script><rect class="s" x="1" y="1" width="9" height="9" onclick="x()"/></svg>';
  const early = { id: "a1", scope: "broll", action: "sketch", status: "answered", shots: [{ id: "B1" }], answer: { kind: "sketches", sketches: { B1: bad }, done: {} } };
  state.asks.push(early);
  const b = createBroll(host);
  assert.doesNotMatch(early.answer.sketches.B1, /script|onclick/);
  const later = { id: "a2", scope: "selection", status: "answered", answer: { kind: "broll", changes: [{ op: "add", kind: "broll", what: "x", sketch: bad, state: "open" }] } };
  assert.equal(b.cleanSketches(later), later);
  assert.doesNotMatch(later.answer.changes[0].sketch, /script|onclick/);
});

// The app's own functions, run with the real B-roll part and a stand-in Studio Helper.
test("app: a video's script has its cues recognised on opening, and its list once when that is ready", async () => {
  const { createBroll } = await import("../public/broll-app.js");
  const app = read("app.js");
  const fn = (name) => {
    const src = new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`).exec(app)?.[0];
    assert.ok(src, `${name} is in app.js`);
    return src;
  };
  const load = fn("loadText");
  assert.match(load, /\{\n\s+opens\+\+;/, "every opening counts");
  assert.match(load, /loadBroll\(\);\s+recogniseHelperFiles\(\);/, "opening a script recognises its files");

  const { host, state } = stage();
  host.getLinkKey = async () => ({ name: "demo-good-script-broll.md", text: LIST });
  const calls = [];
  const page = new Function("state", "studioHelper", "Doc", "isHelperHandle", "$$", `
    let opens = 0, recognised = "", brollApi = null;
    const slash = { open: false }, together = null, renderFolderNote = () => {};
    const brollStatus = () => (brollApi ? brollApi.status() : "none");
    ${fn("helperSaveExtras")}${fn("recogniseHelperFiles")}${fn("brollChanged")}
    return { brollChanged, use: (api) => { brollApi = api; }, open: () => { opens++; recogniseHelperFiles(); } };
  `)(state, { recognise: (handle, extras) => calls.push({ handle, ...extras }) }, D, isHelperHandle, () => []);
  host.brollChanged = page.brollChanged;
  const broll = createBroll(host);
  page.use(broll);

  page.open();
  assert.equal(calls.length, 0, "a script that is no video's is left alone");
  state.handle = { helper: true, videoId: "v" };
  page.open();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].handle, state.handle);
  assert.equal(D.exportPrompter(calls[0].doc), D.exportPrompter(state.doc));
  assert.equal(calls[0].brollMd, null, "the list is not read yet");
  await broll.load();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].brollMd, broll.exports()[0].text);
  page.brollChanged();
  assert.equal(calls.length, 2, "a later change of the list asks nothing again");
  page.open();
  assert.equal(calls.length, 3, "opening it again does");
});

/* ---------- TOOLS-656: two tabs with one B-roll list ---------- */

// The app's own steps on a script's B-roll link and list, read from app.js ("" for a name it does not have).
function appSource(name) {
  const app = read("app.js"), fn = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(app)?.index;
  if (fn !== undefined) return app.slice(fn, app.indexOf("\n}", fn) + 2);
  return new RegExp(`^const ${name} = .*;`, "m").exec(app)?.[0].replace("const", "var") ?? "";
}
const LIST_STEPS = ["keyed", "brollKey", "listKey", "readLink", "readKept", "getLinkKey", "listsHeld", "LATER_MS", "putLists", "moveKeys", "followTitle", "dropKeys"].map(appSource).join("\n");

// Tabs of one browser: one store for the links and the lists kept in it, one lock manager, and files both can write.
// Each tab is a real B-roll part whose shot card is worked as a person does. `slow`: what the next write waits for.
async function brollTabs({ key = "x.md", stored = {}, file = null, wait } = {}) {
  const { createBroll } = await import("../public/broll-app.js");
  // `at`: runs at every wait of a step on the store or the folder, with its number.
  const db = new Map(Object.entries(stored)), files = new Map([[key, "# X\n"]]), locks = tabLocks(), world = { db, file, files, slow: null, writes: 0, locks, wait, steps: 0, at: null, taken: null };
  const land = async (put) => { const w = world.slow; world.slow = null; await w; world.writes++; put(); };
  const step = () => world.at?.(++world.steps);
  const missing = () => Object.assign(new Error("not there"), { name: "NotFoundError" });
  const handleOf = (name) => ({ name, async move(to) { await step(); files.set(to, files.get(this.name)); files.delete(this.name); this.name = to; await step(); }, getFile: async () => ({ lastModified: 1, text: async () => files.get(name) }) });
  const dir = async () => ({ async getFileHandle(name, { create } = {}) { if (!files.has(name)) { if (!create) throw missing(); files.set(name, ""); } return handleOf(name); }, async removeEntry(name) { if (!files.delete(name)) throw missing(); } });
  // The shots a person can still reach: in a list its link leads to, or in a script of its own.
  world.reach = () => [...[...db].filter(([k, v]) => k.startsWith("brollList:") && v && db.get(k.replace("brollList:", "broll:"))).map(([, v]) => v), ...files.values()].join("\n");
  world.list = () => world.file ?? db.get(`brollList:${key}`);
  world.ids = () => B.parseBroll(world.list()).shots.map((s) => s.id);
  world.tab = async (name = key) => {
    const { host, state } = stage(), page = new Map(), lines = [];
    globalThis.window = {};
    const t = { host, state, lines };
    const get = async (k) => { await step(); return db.get(k) ?? null; }, putAll = async (pairs) => { await step(); await land(() => { for (const [k, v] of pairs) db.set(k, v); }); await step(); };
    const set = (k, v) => putAll([[k, v]]);
    const handle = handleOf(name), copies = createLeftCopies({ store: { get: () => null, set() {} }, dir, locks, write: async (h, text) => { files.set(h.name, text); return 1; } });
    Object.assign(state, { name, inBrowser: true, handle });
    const app = t.app = vm.createContext({
      state, Doc: D, store: { get: () => null, del() {} }, brollKeys: Promise.resolve(), scriptKey: () => state.name, browserSaving: true, copies, console,
      idbGet: get, idbRead: get, idbPut: set, idbPutAll: putAll, idbSet: async (k, v) => { await set(k, v); return true; },
      idbLinkedNames: async () => { await step(); return [...db].filter(([k, v]) => /^broll(List)?:/.test(k) && v != null).map(([k]) => k.replace(/^broll(List)?:/, "")); },
      listHeld: (n, fn, ms) => alone(locks, `broll:${n}`, fn, world.wait ?? ms), browserHas: async (n) => files.has(n), sameFile: async (a, b) => a === b,
      nameTaken: async () => { const names = await app.idbLinkedNames(); return world.taken ?? ((n) => files.has(n) || names.includes(n)); },
      createBrowserScript: async (n, text) => copies.create(n, text), saving: { drafts: { ready: async () => () => {}, move() {}, drop() {} } },
      holdOpen: () => copies.open([state.name]), renderTop() {}, updateRecent: async () => {}, quietLine: (text) => lines.push(text), setView() {}, openHandle() {},
    });
    vm.runInContext(LIST_STEPS, app);
    // The title changes and a save follows it, as the app does after each save.
    t.title = async (title) => { state.doc = D.parse(`# ${title}\n\nWords.\n`); await app.followTitle(handle).catch(() => {}); }; // a rename that fails: the save goes on
    Object.assign(host, {
      $: (sel) => {
        if (!page.has(sel)) { const el = stubEl(), on = {}; page.set(sel, Object.assign(el, { on, addEventListener: (type, fn) => { on[type] = fn; } })); }
        return page.get(sel);
      },
      ...Object.fromEntries(["scriptKey", "keyed", "getLinkKey", "putLists", "idbPut", "readKept", "readLink", "listHeld", "sameFile", "quietLine"].map((k) => [k, app[k]])),
      linkedNames: app.idbLinkedNames, fileHeld: (h, fn) => alone(locks, h.name, fn, wait),
      writeHandle: (handle, text) => land(() => { world.file = text; }),
    });
    const el = host.$;
    const done = async () => { for (let i = 0; i < 400 && !el("#shotCard").hidden && el("#scSave").disabled; i++) await new Promise((r) => setTimeout(r, 0)); };
    t.api = createBroll(host);
    await t.api.load();
    t.says = () => (el("#shotCard").hidden || el("#scProblem").hidden ? "" : el("#scProblem").textContent);
    t.open = (id) => t.api.openCard(id ? { mode: "edit", id, anchor: () => null } : { mode: "add", sel: [], anchor: () => null });
    t.press = async (what) => { if (what) el("#scWhat").value = what; el("#shotCard").on.submit({ preventDefault() {} }); await done(); };
    t.removes = async () => { el("#scRemove").on.click(); await done(); };
    t.add = (what) => { t.open(); return t.press(what); };
    t.shot = (id) => t.api.shots().find((s) => s.id === id)?.what;
    t.ask = (id, svg) => {
      const ask = { id: `ask-${id}`, scope: "broll", action: "sketch", status: "answered", shots: [{ id }], answer: { kind: "sketches", sketches: { [id]: svg }, done: {} } };
      state.asks.push(ask);
      return ask;
    };
    t.board = (act) => el("#board").on.click({ target: { closest: (sel) => (sel === "[data-act]" ? { dataset: { act } } : null) } });
    t.keep = async (id) => { el("#board").on.click({ target: { closest: (sel) => (sel === "[data-act]" ? { dataset: { act: "keep", b: id } } : null) } }); for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); };
    return t;
  };
  return world;
}
const ONE = B.addShot(B.newList("X"), { id: "B1", kind: "broll", what: "First shot", over: "", how: "" });
const KEPT = { "broll:x.md": { name: "x-broll.md", draft: true }, "brollList:x.md": ONE };
const LINKED = { "broll:x.md": { name: "list.md", handle: { name: "list.md" } } };
const SVG = (n) => `<svg viewBox="0 0 260 140"><rect class="s" x="${n}" y="1" width="9" height="9"/></svg>`;
const listFile = (world) => { world.db.get("broll:x.md").handle.getFile = async () => ({ text: async () => world.file }); };

test("B-roll, two tabs: a shot added in one tab stays when the other tab adds or changes one, in the browser and in a file (TOOLS-656)", async () => {
  for (const o of [{ stored: KEPT }, { stored: LINKED, file: ONE }]) {
    const world = await brollTabs(o);
    if (o.file) listFile(world);
    const a = await world.tab(), b = await world.tab();
    await a.add("From tab A");
    await b.add("From tab B");
    assert.deepEqual(B.parseBroll(world.list()).shots.map((s) => [s.id, s.what]), [["B1", "First shot"], ["B2", "From tab A"], ["B3", "From tab B"]]);
    a.open("B1");
    await a.press("First shot, better");
    assert.deepEqual([world.ids(), a.shot("B3"), b.says()], [["B1", "B2", "B3"], "From tab B", ""], "and tab A shows tab B's shot too");
    // Both at the same moment: the second reads after the first's write.
    let land;
    world.slow = new Promise((r) => { land = r; });
    const both = [a.add("At once, A"), b.add("At once, B")];
    await new Promise((r) => setTimeout(r, 5));
    land();
    await Promise.all(both);
    assert.deepEqual(B.parseBroll(world.list()).shots.slice(3).map((s) => s.what).sort(), ["At once, A", "At once, B"]);
  }
});

test("B-roll, two tabs: the first shot in both tabs makes one list, with both shots (TOOLS-656)", async () => {
  const world = await brollTabs(), a = await world.tab(), b = await world.tab();
  await a.add("From tab A");
  await b.add("From tab B");
  assert.deepEqual(B.parseBroll(world.list()).shots.map((s) => s.what), ["From tab A", "From tab B"]);
  assert.equal(b.says(), "");
});

test("B-roll, two tabs: a change never lands on a shot that was changed, removed or replaced in the other tab, and the card says so (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab(), b = await world.tab();
  b.open("B1");
  a.open("B1");
  await a.press("Tab A's words");
  await b.press("Tab B's words");
  assert.equal(B.parseBroll(world.list()).shots[0].what, "Tab A's words");
  assert.equal(b.says(), "Not saved: B1 was changed elsewhere. Press again to go on");
  assert.equal(b.shot("B1"), "Tab A's words", "the frame shows it as it is now");
  await b.press();
  assert.deepEqual([B.parseBroll(world.list()).shots[0].what, b.says()], ["Tab B's words", ""], "the second press is the person's choice");
  // Removed there: nothing comes back. Its id given to another shot there: that one stays as it is.
  a.open("B1");
  await a.press("Tab A again"); // refused, and tab A sees tab B's words
  a.open("B1");
  await a.removes();
  assert.deepEqual(world.ids(), []);
  b.open("B1");
  await b.press("Too late");
  assert.deepEqual([world.ids(), b.says()], [[], "Not saved: B1 was removed elsewhere"]);
  await a.add("One");
  const c = await world.tab();
  c.open("B1");
  a.open("B1");
  await a.removes();
  await a.add("Another shot under the same id");
  await c.removes();
  assert.deepEqual([B.parseBroll(world.list()).shots.map((s) => s.what), c.says()], [["Another shot under the same id"], "Not saved: B1 was changed elsewhere. Press again to go on"]);
});

test("B-roll, two tabs: a kept sketch leaves the other tab's shots alone, and never goes over a newer sketch or a shot that is gone (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab(), b = await world.tab();
  await a.add("From tab A");
  const first = b.ask("B1", SVG(1));
  await b.keep("B1");
  assert.deepEqual([world.ids(), Object.keys(B.parseBroll(world.list()).sketches), first.answer.done.B1, b.shot("B2")], [["B1", "B2"], ["B1"], "kept", "From tab A"]);
  const sketch = () => B.parseBroll(world.list()).sketches.B1, was = sketch();
  b.state.asks.length = 0;
  const second = a.ask("B1", SVG(2));
  await a.keep("B1");
  assert.deepEqual([sketch(), a.lines, second.answer.done.B1], [was, ["Not saved: B1 was changed elsewhere"], undefined], "tab B's sketch stays; tab A's still waits");
  await a.keep("B1");
  assert.deepEqual([sketch() === was, second.answer.done.B1], [false, "kept"]);
  const third = b.ask("B2", SVG(3));
  a.open("B2");
  await a.removes();
  await b.keep("B2");
  assert.deepEqual([world.ids(), Object.keys(B.parseBroll(world.list()).sketches), third.answer.done.B2], [["B1"], ["B1"], "undone"]);
  assert.equal(b.lines.at(-1), "Not saved: B2 was removed elsewhere");
});

test("B-roll, two tabs: the agent's change of a shot changed elsewhere waits for a second Keep, and one removed in this tab is not called elsewhere (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab(), b = await world.tab();
  const suggest = (change) => {
    const ask = { id: `plan-${change.op}`, scope: "script", action: "plan", status: "answered", answer: { kind: "broll", changes: [{ state: "open", ...change }] } };
    b.state.asks.push(ask);
    return ask;
  };
  const press = () => b.host.$("#board").on.click({ target: { closest: (sel) => (sel === "[data-act]" ? { dataset: { act: "s-keep", s: `${b.state.asks.at(-1).id}:0` } } : null) } });
  const settle = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0)); };
  const update = suggest({ op: "update", id: "B1", what: "The agent's words" });
  a.open("B1");
  await a.press("Tab A's words");
  press();
  await settle();
  assert.deepEqual([B.parseBroll(world.list()).shots[0].what, update.answer.changes[0].state], ["Tab A's words", "open"]);
  press();
  await settle();
  assert.deepEqual([B.parseBroll(world.list()).shots[0].what, update.answer.changes[0].state], ["The agent's words", "kept"]);
  const lines = b.lines.length, gone = suggest({ op: "update", id: "B1", what: "Too late" });
  b.open("B1");
  b.host.$("#scRemove").on.click();
  press();
  await settle();
  assert.deepEqual([world.ids(), gone.answer.changes[0].state, b.lines.slice(lines)], [[], "undone", []]);
});

test("B-roll, two tabs: a shot moved, or given a sketch, in the other tab is not removed without a word (TOOLS-656)", async () => {
  // Removed from its card, after the other tab moved it.
  let world = await brollTabs({ stored: KEPT }), b = await world.tab();
  b.open("B1");
  world.db.set("brollList:x.md", B.updateShot(ONE, "B1", { over: "Another line" }));
  await b.removes();
  assert.deepEqual([world.ids(), b.says()], [["B1"], "Not saved: B1 was changed elsewhere. Press again to go on"]);
  await b.removes();
  assert.deepEqual(world.ids(), [], "a second press is the person's choice");
  // The agent's removal, and its other words, kept after the other tab kept a new sketch.
  for (const op of ["remove", "update"]) {
    world = await brollTabs({ stored: KEPT });
    const a = await world.tab();
    b = await world.tab();
    const ask = { id: "plan", scope: "script", action: "plan", status: "answered", answer: { kind: "broll", changes: [{ state: "open", op, id: "B1", what: "Other words" }] } };
    b.state.asks.push(ask);
    a.ask("B1", SVG(1));
    await a.keep("B1");
    const keep = async () => { b.host.$("#board").on.click({ target: { closest: (sel) => (sel === "[data-act]" ? { dataset: { act: "s-keep", s: "plan:0" } } : null) } }); for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0)); };
    await keep();
    assert.deepEqual([world.ids(), Object.keys(B.parseBroll(world.list()).sketches), ask.answer.changes[0].state, b.lines], [["B1"], ["B1"], "open", ["Not saved: B1 was changed elsewhere"]]);
    await keep();
    assert.deepEqual([world.ids(), ask.answer.changes[0].state], [op === "remove" ? [] : ["B1"], "kept"]);
  }
});

test("a copy of a script whose file is gone takes the whole B-roll list along, also a big one's sketches (TOOLS-656)", async () => {
  let big = ONE;
  for (const id of ["B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9"]) {
    big = B.setSketch(B.addShot(big, { id, kind: "broll", what: `Shot ${id}`, over: "", how: "" }), id, `data:image/png;base64,${"A".repeat(100_000)}`);
  }
  const world = await brollTabs({ stored: { ...KEPT, "brollList:x.md": big } }), t = await world.tab();
  assert.ok(t.api.roomShare().text.length < 10_000, "guests get a big list without its pictures");
  assert.equal(t.api.listText(), big);
  assert.match(read("app.js"), /renamed: \(from, to, \{ clear, place \}\) => moveKeys\(.*brollApi\.listText\(\)/);
});

test("B-roll, two tabs: a list replaced or unlinked in the other tab is not written again, and one that is a file now holds both tabs' shots (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab(), b = await world.tab();
  await b.add("From tab B");
  // Tab A, which has not seen tab B's shot, saves the list as a file.
  globalThis.window.showSaveFilePicker = async () => ({ name: "list.md", getFile: async () => ({ text: async () => world.file }) });
  a.host.$("#board").on.click({ target: { closest: (sel) => (sel === "[data-act]" ? { dataset: { act: "save-list" } } : null) } });
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
  globalThis.window = {};
  assert.deepEqual([world.ids(), a.shot("B2"), a.api.link().name], [["B1", "B2"], "From tab B", "list.md"]);
  await b.add("After the move");
  assert.deepEqual([world.ids(), world.db.get("brollList:x.md")], [["B1", "B2"], null]);
  assert.match(b.says(), /^Not saved: this script's B-roll list was replaced or unlinked in another tab/);
  assert.equal(b.shot("B2"), "From tab B", "what tab B shows stays");
});

test("B-roll, two tabs: a rename never crosses a write, and a tab that hangs does not block the other for good (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT, wait: 20 }), a = await world.tab();
  let land;
  world.slow = new Promise((r) => { land = r; });
  const adding = a.add("While it is renamed");
  await new Promise((r) => setTimeout(r, 5));
  const renaming = a.title("Y");
  land();
  await Promise.all([adding, renaming]);
  assert.equal(a.state.name, "y.md");
  await a.add("After the rename");
  assert.deepEqual([world.db.get("brollList:x.md"), B.parseBroll(world.db.get("brollList:y.md")).shots.length], [null, 3]);
  let free;
  world.locks.request("broll:y.md", () => new Promise((r) => { free = r; }));
  const before = world.db.get("brollList:y.md");
  await a.add("Another tab hangs");
  assert.deepEqual([a.says(), world.db.get("brollList:y.md")], ["Not saved", before]);
  free();
  await a.press();
  assert.deepEqual([a.says(), B.parseBroll(world.db.get("brollList:y.md")).shots.length], ["", 4], "the next press saves it");
});

// A tab that hangs has the lock of a list, wakes at step `n` of the other tab and writes a shot of its own there.
const pauseMs = (ms) => new Promise((r) => setTimeout(r, ms));
const withShot = (md, what) => B.addShot(md, { id: `B${B.parseBroll(md).shots.length + 1}`, kind: "broll", what, over: "", how: "" });
function hanging(world, name, wakes, { frees = true } = {}) {
  let free, awake = false;
  world.locks.request(`broll:${name}`, () => new Promise((r) => { free = r; }));
  world.steps = 0;
  world.at = async (n) => {
    if (n !== wakes || awake) return;
    awake = true;
    world.db.set(`broll:${name}`, world.db.get(`broll:${name}`) ?? { name: "other.md", draft: true });
    world.db.set(`brollList:${name}`, withShot(world.db.get(`brollList:${name}`) ?? B.newList("Other"), "The other tab's shot"));
    if (frees) free();
    await pauseMs(1);
  };
}

test("B-roll, two tabs: a rename that can't get the lists' locks in time changes nothing, at whichever wait the other tab wakes up (TOOLS-656)", async () => {
  for (const wait of [5, 200]) for (const name of ["x.md", "y.md"]) for (let n = 1; n <= 14; n++) {
    const world = await brollTabs({ stored: KEPT, wait }), a = await world.tab(), where = `wait ${wait}, ${name}, step ${n}`;
    world.taken = () => false; // the names were looked up before the other tab took one
    const late = setTimeout(() => world.at?.(n), 30); // it wakes up at some time, also when the rename waits for it
    hanging(world, name, n);
    await a.title("Y");
    await pauseMs(35);
    clearTimeout(late);
    const mine = a.state.name;
    assert.ok(world.files.has(mine), `${where}: the script is there under its name`);
    assert.match(world.db.get(`brollList:${mine}`) ?? "", /First shot/, `${where}: with its own list`);
    assert.ok(world.db.get(`broll:${mine}`), `${where}: and its link`);
    assert.match(world.reach(), /The other tab's shot/, `${where}: the other tab's shot`);
  }
});

test("B-roll, two tabs: Unlink and Change replace the link and the list in one step, or change nothing and say so, at every wait (TOOLS-656)", async () => {
  for (const change of [false, true]) {
    const go = async (t) => {
      if (change) { t.host.canPick = true; t.host.$("#brollInput").on.change({ target: { files: [{ name: "new.md", text: async () => B.newList("New") }] } }); } else t.board("unlink");
      for (let i = 0; i < 60; i++) await pauseMs(0);
    };
    // The other tab has the lock, changes the list while this one waits, and keeps the lock.
    const world = await brollTabs({ stored: KEPT, wait: 20 }), a = await world.tab();
    hanging(world, "x.md", 0, { frees: false });
    const run = go(a);
    await world.at(0);
    await run;
    assert.deepEqual([world.ids(), world.db.get("broll:x.md"), a.shot("B1"), a.lines], [["B1", "B2"], KEPT["broll:x.md"], "First shot", ["Not saved: another tab is still saving this. Try again"]]);
    // The other tab adds a shot at each wait: it is in the list, or that tab was told it is not saved.
    for (let n = 1; n <= 8; n++) {
      const w = await brollTabs({ stored: KEPT }), one = await w.tab(), two = await w.tab(), where = `${change ? "change" : "unlink"}, step ${n}`;
      let added = null;
      w.steps = 0;
      w.at = (i) => { if (i === n && !added) added = two.add("The other tab's shot"); };
      await go(one);
      await added;
      const link = w.db.get("broll:x.md"), kept = link?.name === "x-broll.md";
      if (kept) assert.deepEqual([w.ids(), one.lines], [["B1", "B2"], ["Not saved: the B-roll list was changed in another tab"]], where);
      else assert.deepEqual([w.db.get("brollList:x.md"), added && /^Not saved/.test(two.says())], [null, added && true], where);
    }
  }
});

test("B-roll, two tabs: Unlink works once the changed list shows, and pressed twice it is done once (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab();
  world.db.set("brollList:x.md", withShot(ONE, "The other tab's shot"));
  a.host.ui.view = "board";
  a.board("unlink");
  await pauseMs(10);
  assert.match(a.host.$("#board").innerHTML, /Not saved: the B-roll list was changed in another tab/, "the Storyboard says so: Unlink is pressed there");
  assert.equal(a.shot("B2"), "The other tab's shot", "the list shows as it is now");
  a.board("unlink");
  a.board("unlink");
  await pauseMs(10);
  assert.deepEqual([world.db.get("broll:x.md"), world.db.get("brollList:x.md"), a.api.status(), a.lines, /Not saved/.test(a.host.$("#board").innerHTML)], [null, null, "none", [], false]);
});

test("B-roll: a rename or an unlink that stops at any wait leaves every shot with its script (TOOLS-656)", async () => {
  for (let n = 1; n <= 16; n++) {
    const world = await brollTabs({ stored: KEPT }), a = await world.tab();
    world.at = (i) => (i === n ? new Promise(() => {}) : null); // the tab goes away here
    a.title("Y");
    await pauseMs(5);
    const [name] = world.files.keys();
    assert.match(world.db.get(`brollList:${name}`) ?? "", /First shot/, `rename, step ${n}: ${name} has its list`);
    assert.ok(world.db.get(`broll:${name}`), `rename, step ${n}: and its link`);
    const w = await brollTabs({ stored: KEPT }), b = await w.tab();
    w.steps = 0;
    w.at = (i) => (i === n ? new Promise(() => {}) : null);
    b.board("unlink");
    await pauseMs(5);
    assert.equal(!!w.db.get("broll:x.md"), !!w.db.get("brollList:x.md"), `unlink, step ${n}: the link and the list are both there, or both gone`);
  }
});

test("B-roll, two tabs: after a rename that had to wait, another script never takes a name with a list, nor empties it (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT, wait: 10 }), a = await world.tab();
  world.files.set("c.md", "# C\n");
  world.taken = () => false;
  const c = await world.tab("c.md");
  hanging(world, "y.md", 0);
  await a.title("Y");
  await c.title("X");
  assert.match(world.reach(), /First shot/);
  assert.match(world.db.get("brollList:x.md") ?? "", /First shot/, "the list that waits is not emptied");
  assert.equal(c.state.name, "c.md", "the name is taken");
});

test("B-roll, two tabs: two moves in opposite directions never wait for each other, and a list goes along once (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT, wait: 200 }), a = await world.tab(), b = await world.tab(), start = Date.now();
  await Promise.all([a.app.moveKeys("x.md", "y.md", () => true, { clear: true }), b.app.moveKeys("y.md", "x.md", () => true, { clear: true })]);
  assert.ok(Date.now() - start < 150, "no wait ran out");
  assert.equal(["x.md", "y.md"].filter((n) => world.db.get(`brollList:${n}`) === ONE).length, 1);
});

test("B-roll: a script saved over a file with a B-roll list of its own keeps that list as a script; a move that can't be made changes nothing (TOOLS-656)", async () => {
  const other = withShot(B.newList("Old talk"), "The file's own shot"), stored = { ...KEPT, "broll:file:f": { name: "old.md", draft: true }, "brollList:file:f": other };
  const world = await brollTabs({ stored }), a = await world.tab();
  assert.equal(await a.app.moveKeys("x.md", "file:f", () => true, { clear: true }), true);
  assert.deepEqual([world.db.get("brollList:file:f"), world.db.get("brollList:x.md"), world.files.get("old-talk-b-roll-list.md")], [ONE, null, other]);
  assert.deepEqual(a.lines, ["This file had another B-roll list. It is kept as old-talk-b-roll-list.md"]);
  // Another script opened before it was placed, a tab that hangs, a storage that refuses: both lists stay where they are.
  for (const how of ["left", "late", "full"]) {
    const w = await brollTabs({ stored, wait: 10 }), t = await w.tab();
    if (how === "late") hanging(w, "file:f", 0);
    if (how === "full") t.app.idbPutAll = async () => { throw new Error("full"); };
    let placed = 0;
    const move = t.app.moveKeys("x.md", "file:f", () => { placed++; return false; }, { clear: true });
    if (how === "left") assert.equal(await move, false); else await assert.rejects(move);
    assert.deepEqual([placed, w.db.get("brollList:x.md"), w.db.get("brollList:file:f"), t.lines], [how === "left" ? 1 : 0, ONE, other, []], how);
  }
});

test("B-roll: a deleted script's list goes, but never one of a new script that has the name by then (TOOLS-656)", async () => {
  const world = await brollTabs({ stored: KEPT }), a = await world.tab();
  a.app.dropKeys("x.md");
  await pauseMs(5);
  assert.equal(world.db.get("brollList:x.md"), ONE, "a script has the name");
  world.files.delete("x.md");
  a.app.dropKeys("x.md");
  await pauseMs(5);
  assert.deepEqual([world.db.get("broll:x.md"), world.db.get("brollList:x.md")], [null, null]);
});
