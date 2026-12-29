import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse, serialize, exportPrompter } from "../public/doc.js";
import * as B from "../public/broll.js";
import { videoFolder, writeFolder, inspectVideoFolder, resolveFolderFilePath } from "../public/video-folder.js";
import { createHelperClient, LAYOUT_SIX, LAYOUT_FLAT } from "../public/suite/video-folder.js";
import { createSaving } from "../public/saving.js";
import { createStudioHelper, writtenStore, isHelperHandle, sameHelperHandle, helperKeyOf } from "../public/studio-helper.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const SCRIPT = read("../public/samples/demo-good-script.md");
const LIST = read("../public/samples/demo-good-script-broll.md");
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function buildSample(over = {}) {
  const doc = parse(SCRIPT);
  const { shots, sketches } = B.parseBroll(LIST);
  B.matchShots(doc, shots);
  return {
    doc,
    scriptText: serialize(doc),
    shots: B.scriptOrder(doc, shots),
    sketches: { ...sketches, [shots[0].id]: PNG },
    title: "Demo video",
    date: new Date(2026, 11, 16, 10, 0),
    linked: true,
    broll: B,
    ...over,
  };
}

// Full FileSystemDirectoryHandle stub supporting .values(), nested dirs, and files.
function fakeTree({ dirs = [], files: start = {}, name = "EP01" } = {}) {
  const files = new Map(Object.entries(start));
  const dirSet = new Set(dirs);
  for (const p of files.keys()) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) dirSet.add(parts.slice(0, i).join("/"));
  }
  const makeFileHandle = (fullPath) => ({
    kind: "file",
    name: fullPath.split("/").at(-1),
    async getFile() {
      const d = files.get(fullPath);
      return {
        size: typeof d === "string" ? d.length : d.byteLength,
        lastModified: 1700000000000,
        async text() { return typeof d === "string" ? d : new TextDecoder().decode(d); },
        async arrayBuffer() { return typeof d === "string" ? new TextEncoder().encode(d).buffer : d.buffer; },
      };
    },
    async createWritable() {
      let data;
      return {
        async write(d) { data = d; },
        async close() { files.set(fullPath, data); },
      };
    },
  });
  const makeDirHandle = (prefix) => ({
    kind: "directory",
    name: prefix ? prefix.replace(/\/$/, "").split("/").at(-1) : name,
    async *values() {
      const seen = new Set();
      for (const d of dirSet) {
        if (!d.startsWith(prefix)) continue;
        const rest = d.slice(prefix.length);
        const seg = rest.split("/")[0];
        if (seg && !seen.has(`d:${seg}`)) {
          seen.add(`d:${seg}`);
          yield makeDirHandle(`${prefix}${seg}/`);
        }
      }
      for (const f of files.keys()) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        if (!rest.includes("/") && !seen.has(`f:${rest}`)) {
          seen.add(`f:${rest}`);
          yield makeFileHandle(f);
        }
      }
    },
    async getFileHandle(fname, { create = false } = {}) {
      const fullPath = `${prefix}${fname}`;
      if (!files.has(fullPath) && !create) {
        throw Object.assign(new Error(`Not found: ${fullPath}`), { name: "NotFoundError" });
      }
      return makeFileHandle(fullPath);
    },
    async getDirectoryHandle(dname, { create = false } = {}) {
      const fullDir = `${prefix}${dname}`;
      if (!dirSet.has(fullDir)) {
        if (!create) throw Object.assign(new Error(`Not found: ${fullDir}`), { name: "NotFoundError" });
        dirSet.add(fullDir);
      }
      return makeDirHandle(`${fullDir}/`);
    },
  });
  return { dir: makeDirHandle(""), files, dirs: dirSet };
}

test("6-folder routing: writeFolder routes all script, cue, B-roll, link and picture files into 05 Script and notes/", async () => {
  const sample = buildSample();
  const pack = videoFolder(sample);
  const { dir, files } = fakeTree({
    dirs: ["01 Final", "02 Publishing", "03 Thumbnails", "04 Edit project", "05 Script and notes", "06 Source recordings"],
  });

  const out = await writeFolder(dir, pack.files, { saved: "2026-12-16" });
  assert.equal(out.layout, LAYOUT_SIX);
  assert.deepEqual(out.kept, []);
  for (const rel of [
    "05 Script and notes/script.md",
    "05 Script and notes/prompter.md",
    "05 Script and notes/recording-notes.md",
    "05 Script and notes/b-roll.md",
    "05 Script and notes/b-roll.json",
    "05 Script and notes/prompter-link.txt",
    "05 Script and notes/save-receipt.md",
  ]) {
    assert.ok(files.has(rel), `expected ${rel} to be written`);
    assert.ok(out.written.includes(rel), `expected written[] to include ${rel}`);
  }
  // b-roll.md links each picture by this name, so it must land at exactly this place.
  const pictures = pack.files.map((f) => f.name).filter((name) => name.startsWith("pictures/"));
  assert.ok(pictures.length, "the sample has a picture");
  for (const name of pictures) {
    assert.ok(files.has(`05 Script and notes/${name}`), `expected ${name} under 05 Script and notes/`);
    assert.ok(files.get("05 Script and notes/b-roll.md").includes(name), `expected b-roll.md to link ${name}`);
  }
  assert.ok(!files.has("script.md"), "root script.md is not created in 6-folder layout");
  assert.equal(files.get("05 Script and notes/script.md"), sample.scriptText);
});

test("6-folder routing: existing 05 Script and notes/prompter.md is kept and used for prompter-link.txt", async () => {
  const sample = buildSample();
  const pack = videoFolder(sample);
  const customCues = "# Custom Cues\n\n### **1 · Hook · 0:10**\n\nKeep this custom cue line intact.\n";
  const { dir, files } = fakeTree({
    dirs: ["01 Final", "05 Script and notes"],
    files: { "05 Script and notes/prompter.md": customCues },
  });

  const out = await writeFolder(dir, pack.files, { saved: "2026-12-16" });
  assert.equal(out.layout, LAYOUT_SIX);
  assert.deepEqual(out.kept, ["05 Script and notes/prompter.md"]);
  assert.equal(files.get("05 Script and notes/prompter.md"), customCues);
  assert.ok(files.has("05 Script and notes/prompter-link.txt"));
  assert.match(files.get("05 Script and notes/prompter-link.txt"), /^https:\/\/prompter\.techies\.tools\/#s=/);
});

test("6-folder routing: a folder's layout resolves script.md and b-roll.md from 05 Script and notes/ and flat root", async () => {
  const six = fakeTree({
    dirs: ["01 Final", "05 Script and notes"],
    files: {
      "05 Script and notes/script.md": "# Six folder script\n",
      "05 Script and notes/b-roll.md": "# B-roll\n",
    },
  });
  const sixRes = await inspectVideoFolder(six.dir);
  assert.equal(sixRes.layout, LAYOUT_SIX);
  assert.equal(resolveFolderFilePath("script.md", sixRes.paths), "05 Script and notes/script.md");
  assert.equal(resolveFolderFilePath("b-roll.md", sixRes.paths), "05 Script and notes/b-roll.md");

  const flat = fakeTree({
    files: { "script.md": "# Flat folder script\n" },
  });
  const flatRes = await inspectVideoFolder(flat.dir);
  assert.equal(flatRes.layout, LAYOUT_FLAT);
  assert.equal(resolveFolderFilePath("script.md", flatRes.paths), "script.md");
  assert.equal(resolveFolderFilePath("b-roll.md", flatRes.paths), "b-roll.md");
});

test("flat backward compatibility: writeFolder keeps flat folders writing at root", async () => {
  const sample = buildSample();
  const pack = videoFolder(sample);
  const { dir, files } = fakeTree({ files: { "notes.txt": "flat" } });

  const out = await writeFolder(dir, pack.files, { saved: "2026-12-16" });
  assert.equal(out.layout, LAYOUT_FLAT);
  assert.ok(files.has("script.md"));
  assert.ok(files.has("prompter.md"));
  assert.ok(files.has("b-roll.md"));
  assert.ok(files.has("prompter-link.txt"));
  assert.ok([...files.keys()].some((k) => k.startsWith("pictures/")));
  assert.ok(!files.has("05 Script and notes/script.md"));
});

test("studio helper: loads script on helperready, avoids clobbering active typing or unsaved edits, and auto-saves roles", async () => {
  const roleStore = new Map([
    ["vid-1:script", "# Video One\n\nOpening line.\n"],
    ["vid-2:script", "# Video Two\n\nSecond script.\n"],
  ]);
  const writes = [];
  const fakeClient = {
    async readRole(id, role) {
      const k = `${id}:${role}`;
      if (!roleStore.has(k)) return null;
      return { id, role, text: roleStore.get(k) };
    },
    async writeRole(id, role, content) {
      roleStore.set(`${id}:${role}`, content);
      writes.push({ id, role, content });
      return { ok: true, id, role };
    },
  };

  let curState = { doc: null, handle: null, guest: false, hasRoomLink: false };
  let dirty = false;
  let typing = false;
  const loaded = [];
  const banners = [];

  const helper = createStudioHelper({
    client: fakeClient,
    getState: () => curState,
    isDirty: () => dirty,
    isActivelyTyping: () => typing,
    ...opener((handle, text) => {
      loaded.push({ text, handle });
      curState = { doc: parse(text), handle, guest: false, hasRoomLink: false };
    }),
    showSwitchBanner: (video, proceed) => banners.push({ video, proceed }),
    exportPrompter: (doc) => exportPrompter(doc),
  });

  for (const activeId of ["", "gone"]) {
    assert.deepEqual(await helper.onHelperReady({ videos: [{ id: "vid-1" }], activeId }), { action: "none" });
    assert.equal(loaded.length, 0);
  }

  // 1. Initial helperready loads active video script.
  const r1 = await helper.onHelperReady({ videos: [{ id: "vid-1", title: "Video One" }, { id: "vid-2", title: "Video Two" }], activeId: "vid-1" });
  assert.equal(r1.action, "loaded");
  assert.equal(loaded.length, 1);
  assert.ok(isHelperHandle(curState.handle));
  assert.equal(helperKeyOf(curState.handle), "helper:vid-1:script");
  assert.ok(sameHelperHandle(curState.handle, helper.makeHandle("vid-1")));

  // 2. Repeated helperready (e.g. from file-changed poll after autosave) does NOT reload/clobber.
  const r2 = await helper.onHelperReady({ videos: [{ id: "vid-1", title: "Video One" }], activeId: "vid-1" });
  assert.equal(r2.action, "skip");
  assert.equal(r2.reason, "same-video");
  assert.equal(loaded.length, 1);

  // 3. Auto-save writes script + prompter (when absent) + brollMd.
  const edited = "# Video One\n\nUpdated opening line.\n";
  await helper.writeHandle(curState.handle, edited, { doc: parse(edited), brollMd: "# B-roll\n" });
  assert.equal(roleStore.get("vid-1:script"), edited);
  assert.ok(roleStore.get("vid-1:prompter").includes("Updated opening line."));
  assert.equal(roleStore.get("vid-1:brollMd"), "# B-roll\n");

  // 4. Hand-edited prompter.md is preserved on subsequent script auto-saves.
  roleStore.set("vid-1:prompter", "Hand-edited cues by Lex");
  const edited2 = "# Video One\n\nSecond edit.\n";
  await helper.writeHandle(curState.handle, edited2, { doc: parse(edited2) });
  assert.equal(roleStore.get("vid-1:script"), edited2);
  assert.equal(roleStore.get("vid-1:prompter"), "Hand-edited cues by Lex");

  // 5. Active typing during videoselect prompts instead of clobbering.
  typing = true;
  const r3 = await helper.onVideoSelect({ id: "vid-2", video: { id: "vid-2", title: "Video Two" } });
  assert.equal(r3.action, "prompted");
  assert.equal(banners.length, 1);
  assert.equal(curState.handle.videoId, "vid-1");

  // 6. Confirming the banner proceeds cleanly to vid-2.
  typing = false;
  await banners[0].proceed();
  assert.equal(curState.handle.videoId, "vid-2");
  assert.equal(loaded.at(-1).text, "# Video Two\n\nSecond script.\n");

  // 7. Unsaved local non-helper script is never clobbered on helperready.
  curState = { doc: parse("# Local unsaved\n"), handle: null, guest: false, hasRoomLink: false };
  dirty = true;
  const r4 = await helper.onHelperReady({ videos: [{ id: "vid-1", title: "Video One" }], activeId: "vid-1" });
  assert.equal(r4.action, "skip");
  assert.equal(r4.reason, "editor-busy");
});

// The app's side of opening: it reads the video's script and opens it when nothing was asked for since. The real one
// (openHandle) runs in drafts.test.mjs.
function opener(open) {
  let asked = 0;
  return {
    takeNumber: () => ++asked,
    async loadScript(handle, { mine, starter }) {
      const file = await handle.getFile().catch(() => null); // safe to drop: a video that can't be read opens nothing, as below
      if (!file || mine !== asked || (file.missing && starter == null)) return false;
      handle.absent = file.missing;
      open(handle, file.missing ? starter : await file.text());
      return true;
    },
  };
}
// A Studio Helper folder in memory; `kept` stands in for the browser's local storage, so a second helper is a reload.
function helperFolder(files = {}) {
  const roles = new Map(Object.entries(files)), kept = new Map(), loaded = [];
  const client = {
    readRole: async (id, role) => (roles.has(`${id}:${role}`) ? { text: roles.get(`${id}:${role}`) } : null),
    writeRole: async (id, role, text) => { roles.set(`${id}:${role}`, text); },
  };
  let open = null;
  const written = { get: (k) => kept.get(k) ?? null, set: (k, v) => kept.set(k, v) };
  const tab = () => createStudioHelper({
    client,
    getState: () => ({ doc: open && {}, handle: open, guest: false, hasRoomLink: false }),
    isDirty: () => false,
    ...opener((handle) => { open = handle; loaded.push(handle.videoId); }),
    exportPrompter: (doc) => doc.cues,
    written,
  });
  return { roles, client, loaded, tab, written, open: (handle) => { open = handle; } };
}

test("studio helper: a b-roll.md or prompter.md someone else wrote survives every script save", async () => {
  const f = helperFolder({ "v:brollMd": "# Notes by hand\n", "v:prompter": "Cues by hand" });
  const helper = f.tab(), handle = helper.makeHandle("v");
  f.open(handle);
  for (const n of [1, 2]) await helper.writeHandle(handle, `Script ${n}`, { doc: { cues: `Cues ${n}` }, brollMd: `# List ${n}\n` });
  assert.equal(f.roles.get("v:script"), "Script 2");
  assert.equal(f.roles.get("v:brollMd"), "# Notes by hand\n");
  assert.equal(f.roles.get("v:prompter"), "Cues by hand");
});

test("studio helper: a file someone else wrote stays theirs, also when it equals what a save would write", async () => {
  const f = helperFolder({ "v:brollMd": "# List 2\n", "v:prompter": "Cues 2" });
  const helper = f.tab(), handle = helper.makeHandle("v");
  f.open(handle);
  for (const n of [2, 3]) await helper.writeHandle(handle, `Script ${n}`, { doc: { cues: `Cues ${n}` }, brollMd: `# List ${n}\n` });
  assert.equal(f.roles.get("v:script"), "Script 3");
  assert.equal(f.roles.get("v:brollMd"), "# List 2\n");
  assert.equal(f.roles.get("v:prompter"), "Cues 2");
});

test("studio helper: its own b-roll.md and prompter.md keep updating, also after a reload, until someone edits them", async () => {
  const f = helperFolder();
  let helper = f.tab();
  const handle = helper.makeHandle("v");
  f.open(handle);
  const save = (n) => helper.writeHandle(handle, `Script ${n}`, { doc: { cues: `Cues ${n}` }, brollMd: `# List ${n}\n` });
  await save(1);
  await save(2);
  assert.equal(f.roles.get("v:brollMd"), "# List 2\n");
  helper = f.tab();
  await save(3);
  assert.equal(f.roles.get("v:brollMd"), "# List 3\n");
  assert.equal(f.roles.get("v:prompter"), "Cues 3");
  f.roles.set("v:brollMd", "# List 3, edited by hand\n");
  await save(4);
  assert.equal(f.roles.get("v:brollMd"), "# List 3, edited by hand\n");
  assert.equal(f.roles.get("v:prompter"), "Cues 4");
});

test("studio helper: a b-roll.md that can't be read is left alone, and the script still saves", async () => {
  const f = helperFolder({ "v:brollMd": "# Notes by hand\n" });
  const helper = f.tab(), handle = helper.makeHandle("v");
  f.open(handle);
  f.client.readRole = async () => { throw new Error("HTTP 500"); };
  await helper.writeHandle(handle, "Script", { brollMd: "# List\n" });
  assert.equal(f.roles.get("v:script"), "Script");
  assert.equal(f.roles.get("v:brollMd"), "# Notes by hand\n");
});

// The real saving module over a helper folder, as app.js wires it. The script's file is read only after `letGo()`.
function savingInFolder() {
  const f = helperFolder({ "a:script": "A0", "b:script": "B0" });
  const helper = f.tab(), read = f.client.readRole;
  let letGo;
  const held = new Promise((r) => { letGo = r; });
  f.client.readRole = async (id, role) => { if (id === "a" && role === "script") await held; return read(id, role); };
  const script = { handle: null, name: "", savedText: "" }, ed = { n: "" };
  const saving = createSaving({
    script,
    editor: {
      ready: () => true, doc: () => ed, text: () => ed.n, dirty: () => ed.n !== script.savedText, paused: () => false,
      extras: () => ({ doc: { cues: `Cues ${ed.n}` }, brollMd: `# List ${ed.n}\n` }),
    },
    files: { write: (h, text, extras) => helper.writeHandle(h, text, extras), file: (h) => h.getFile(), permitted: async () => true, pickSave: null, download() {} },
    browser: null,
    drafts: { get: () => null, set: () => true, del() {} },
    clock: { now: () => 1, later: () => 0, cancel() {} },
    on: Object.fromEntries(["status", "conflict", "written", "done", "renamed", "placed", "left"].map((k) => [k, () => {}])),
  });
  const open = (id) => {
    ed.n = f.roles.get(`${id}:script`);
    f.open(helper.makeHandle(id));
    saving.open({ handle: helper.makeHandle(id), name: `${id}.md`, savedText: ed.n, modified: 1 });
  };
  return { f, helper, saving, ed, open, letGo };
}
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 0)); assert.ok(ok(), "settled"); };

for (const queued of [false, true]) {
  test(`studio helper: leaving a video while its save is ${queued ? "waiting behind another" : "on its way"} gives its own files its last change`, async () => {
    const { f, saving, ed, open, letGo } = savingInFolder();
    open("a");
    ed.n = "A1";
    saving.flush();
    if (queued) { ed.n = "A2"; saving.flush(); }
    open("b");
    letGo();
    const last = queued ? "A2" : "A1";
    await until(() => f.roles.get("a:script") === last && f.roles.get("a:brollMd") === `# List ${last}\n`);
    assert.equal(f.roles.get("a:prompter"), `Cues ${last}`);
    assert.equal(f.roles.get("b:script"), "B0");
    assert.equal(f.roles.has("b:prompter"), false);
    assert.equal(f.roles.has("b:brollMd"), false);
  });
}

test("studio helper: a script saved without cues or a list writes only the script", async () => {
  const f = helperFolder(), helper = f.tab();
  f.open(helper.makeHandle("b"));
  await helper.writeHandle(helper.makeHandle("a"), "Script A");
  assert.deepEqual([...f.roles], [["a:script", "Script A"]]);
});

test("studio helper: with two quick picks the last one opens, whichever answers first", async () => {
  const f = helperFolder({ "a:script": "A", "b:script": "B" });
  const helper = f.tab(), read = f.client.readRole;
  let answerA;
  f.client.readRole = async (id, role) => { if (id === "a") await new Promise((r) => { answerA = r; }); return read(id, role); };
  const a = helper.onVideoSelect({ id: "a" });
  await helper.onVideoSelect({ id: "b" });
  answerA();
  assert.equal((await a).action, "skip");
  assert.deepEqual(f.loaded, ["b"]);
});

test("studio helper: a pick that waits in the switch banner also stops an older pick", async () => {
  const f = helperFolder({ "a:script": "A", "b:script": "B" }), read = f.client.readRole;
  let typing = false, answerA;
  const loaded = [];
  const helper = createStudioHelper({
    client: f.client, getState: () => ({ doc: null, handle: null }), isDirty: () => false,
    isActivelyTyping: () => typing, ...opener((handle, text) => loaded.push(text)),
  });
  f.client.readRole = async (id, role) => { if (id === "a") await new Promise((r) => { answerA = r; }); return read(id, role); };
  const a = helper.onVideoSelect({ id: "a" });
  typing = true;
  assert.equal((await helper.onVideoSelect({ id: "b" })).action, "prompted");
  answerA();
  assert.equal((await a).action, "skip");
  assert.deepEqual(loaded, []);
});

test("studio helper: picking the open video again stops an older pick still on its way", async () => {
  const f = helperFolder({ "a:script": "A", "b:script": "B" });
  const helper = f.tab(), read = f.client.readRole;
  await helper.onVideoSelect({ id: "a" });
  let answerB;
  f.client.readRole = async (id, role) => { if (id === "b") await new Promise((r) => { answerB = r; }); return read(id, role); };
  const b = helper.onVideoSelect({ id: "b" });
  assert.equal((await helper.onVideoSelect({ id: "a" })).reason, "same-video");
  answerB();
  assert.equal((await b).action, "skip");
  assert.deepEqual(f.loaded, ["a"]);
});

// The helper answers nothing for the prompter file while `down`; `lose`: a write lands, but its answer does not come back.
function prompterFolder(files) {
  const f = helperFolder(files), { readRole, writeRole } = f.client, said = [], f2 = Object.assign(f, { down: false, lose: false, said });
  f.client.readRole = async (id, role) => { if (role === "prompter" && f2.down) throw new Error("HTTP 500"); return readRole(id, role); };
  f.client.writeRole = async (id, role, text) => { await writeRole(id, role, text); if (role === "prompter" && f2.lose) throw new Error("Failed to fetch"); };
  f.helper = createStudioHelper({ client: f.client, getState: () => ({}), isDirty: () => false, loadScript() {}, exportPrompter: (doc) => doc.cues, written: f.written, onPrompter: (_, ok) => said.push(ok) });
  return f2;
}
test("studio helper: a prompter file that could not be read on opening is still known as the editor's own later (TOOLS-657)", async () => {
  for (const hand of [false, true]) {
    const f = prompterFolder({ "v:prompter": hand ? "Cues by hand" : "Cues V" }), handle = f.helper.makeHandle("v");
    f.down = true;
    await f.helper.recognise(handle, { doc: { cues: "Cues V" } });
    await f.helper.writeHandle(handle, "Script W", { doc: { cues: "Cues W" } });
    f.down = false;
    await f.helper.writeHandle(handle, "Script X", { doc: { cues: "Cues X" } });
    assert.deepEqual([f.roles.get("v:prompter"), f.said], [hand ? "Cues by hand" : "Cues X", [false, true]]);
  }
});

test("studio helper: a prompter file written while the answer got lost is still the editor's own (TOOLS-657)", async () => {
  const f = prompterFolder({}), handle = f.helper.makeHandle("v");
  await f.helper.writeHandle(handle, "Script V", { doc: { cues: "Cues V" } });
  f.lose = true;
  await f.helper.writeHandle(handle, "Script W", { doc: { cues: "Cues W" } });
  f.lose = false;
  await f.helper.writeHandle(handle, "Script X", { doc: { cues: "Cues X" } });
  assert.deepEqual([f.roles.get("v:prompter"), f.said], ["Cues X", [true, false, true]]);
});

test("studio helper: a prompter file written while the answer got lost is still the editor's own after a reload (TOOLS-657)", async () => {
  const f = prompterFolder({ "v:prompter": "Cues V" }), handle = f.helper.makeHandle("v");
  await f.helper.recognise(handle, { doc: { cues: "Cues V" } });
  f.lose = true;
  await f.helper.writeHandle(handle, "Script W", { doc: { cues: "Cues W" } });
  f.lose = false;
  const again = f.tab(); // the reload
  await again.writeHandle(handle, "Script X", { doc: { cues: "Cues X" } });
  assert.equal(f.roles.get("v:prompter"), "Cues X");
  f.roles.set("v:prompter", "Cues W"); // put back by hand: no longer this editor's own
  await again.writeHandle(handle, "Script Y", { doc: { cues: "Cues Y" } });
  assert.equal(f.roles.get("v:prompter"), "Cues W");
});

test("studio helper: its own files from before it kept a record are recognised on opening, hand-changed ones are not", async () => {
  const before = { "v:prompter": "Cues 1", "v:brollMd": B.exportBroll([{ id: "B1", kind: "broll", what: "Desk", over: "Hi" }], {}, { title: "V" }) };
  for (const edited of [false, true]) {
    const f = helperFolder(edited ? { "v:prompter": "Cues 1, by hand", "v:brollMd": before["v:brollMd"].replace("Desk", "Desk by hand") } : before);
    const start = { ...Object.fromEntries(f.roles) };
    const helper = f.tab(), handle = helper.makeHandle("v");
    f.open(handle);
    await helper.recognise(handle, { doc: { cues: "Cues 1" }, brollMd: before["v:brollMd"] });
    await helper.writeHandle(handle, "Script 2", { doc: { cues: "Cues 2" }, brollMd: "# List 2\n" });
    assert.equal(f.roles.get("v:prompter"), edited ? start["v:prompter"] : "Cues 2");
    assert.equal(f.roles.get("v:brollMd"), edited ? start["v:brollMd"] : "# List 2\n");
  }
});

// A known limit: such a file can't be told from one changed by hand, so it stays until someone deletes it.
test("studio helper: an old b-roll.md from before the list's last change is left as it is, and a deleted one is written anew", async () => {
  const list = (what) => B.exportBroll([{ id: "B1", kind: "broll", what, over: "Hi" }], {}, { title: "V" });
  const f = helperFolder({ "v:brollMd": list("Desk") });
  const helper = f.tab(), handle = helper.makeHandle("v");
  f.open(handle);
  await helper.recognise(handle, { brollMd: list("Desk at night") });
  await helper.writeHandle(handle, "Script 2", { brollMd: list("Desk at dawn") });
  assert.equal(f.roles.get("v:brollMd"), list("Desk"));
  f.roles.delete("v:brollMd");
  await helper.writeHandle(handle, "Script 3", { brollMd: list("Desk at dawn") });
  assert.equal(f.roles.get("v:brollMd"), list("Desk at dawn"));
});

test("studio helper: a save that finishes while an old file is being recognised keeps its own record", async () => {
  const f = helperFolder({ "v:prompter": "Cues 1" });
  const helper = f.tab(), handle = helper.makeHandle("v"), read = f.client.readRole;
  f.open(handle);
  let answer;
  f.client.readRole = async (id, role) => {
    f.client.readRole = read;
    const old = await read(id, role);
    await new Promise((done) => { answer = done; });
    return old;
  };
  const recognising = helper.recognise(handle, { doc: { cues: "Cues 1" } });
  while (!answer) await Promise.resolve();
  f.roles.delete("v:prompter");
  await helper.writeHandle(handle, "Script 2", { doc: { cues: "Cues 2" } });
  answer();
  await recognising;
  await helper.writeHandle(handle, "Script 3", { doc: { cues: "Cues 3" } });
  assert.equal(f.roles.get("v:prompter"), "Cues 3");
});

test("studio helper: a save while an old file is still being recognised writes the new text", async () => {
  const f = helperFolder({ "v:prompter": "Cues 1", "v:brollMd": "# List 1\n" });
  const helper = f.tab(), handle = helper.makeHandle("v"), read = f.client.readRole;
  f.open(handle);
  let answer;
  f.client.readRole = async (id, role) => {
    f.client.readRole = read;
    const old = await read(id, role);
    await new Promise((done) => { answer = done; });
    return old;
  };
  const recognising = helper.recognise(handle, { doc: { cues: "Cues 1" }, brollMd: "# List 1\n" });
  while (!answer) await Promise.resolve();
  await helper.writeHandle(handle, "Script 2", { doc: { cues: "Cues 2" }, brollMd: "# List 2\n" });
  assert.equal(f.roles.get("v:prompter"), "Cues 2");
  assert.equal(f.roles.get("v:brollMd"), "# List 2\n");
  answer();
  await recognising;
  f.roles.set("v:prompter", "Cues 1"); // put back by hand: no longer this editor's own
  await helper.writeHandle(handle, "Script 3", { doc: { cues: "Cues 3" }, brollMd: "# List 3\n" });
  assert.equal(f.roles.get("v:prompter"), "Cues 1");
  assert.equal(f.roles.get("v:brollMd"), "# List 3\n");
});

test("studio helper: what it wrote outlives a reload, and a blocked storage still remembers in this tab", () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  writtenStore(() => storage, "p:").set("v:brollMd", "abc");
  assert.equal(writtenStore(() => storage, "p:").get("v:brollMd"), "abc");
  const blocked = writtenStore(() => { throw new Error("blocked"); });
  assert.equal(blocked.get("v:brollMd"), undefined);
  blocked.set("v:brollMd", "abc");
  assert.equal(blocked.get("v:brollMd"), "abc");
  const full = writtenStore(() => ({ getItem: () => "old", setItem: () => { throw new Error("full"); } }));
  assert.equal(full.get("v:brollMd"), "old");
  full.set("v:brollMd", "new");
  assert.equal(full.get("v:brollMd"), "new");
  let refuse = true;
  const again = writtenStore(() => ({ getItem: storage.getItem, setItem: (k, v) => { if (refuse) throw new Error("full"); kept.set(k, v); } }), "q:");
  again.set("k", "a");
  refuse = false;
  again.set("k", "b");
  kept.set("q:k", "c");
  assert.equal(again.get("k"), "c");
});

test("studio helper fallback: offline helper probe fails silently and read errors do not throw", async () => {
  const offlineClient = createHelperClient({
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
    probeTimeoutMs: 50,
  });
  const probed = await offlineClient.probe();
  assert.deepEqual(probed, { ok: false });

  const helper = createStudioHelper({
    client: offlineClient,
    getState: () => ({ doc: null, handle: null, guest: false, hasRoomLink: false }),
    isDirty: () => false,
    ...opener(() => { throw new Error("should not load when offline"); }),
  });
  const res = await helper.onHelperReady({ videos: [{ id: "vid-1" }], activeId: "vid-1" });
  assert.equal(res.action, "skip");
});

test("index.html enables optional Studio Helper on techies-suite element", () => {
  const html = read("../public/index.html");
  assert.match(html, /<techies-suite\b[^>]*\bapp="script"[^>]*\bplacement="header"[^>]*\benable-helper\b[^>]*><\/techies-suite>/);
});

// A helper that names versions, as the Studio Helper does: a save from an old one is refused with 409.
function versionedClient(files) {
  let n = 0;
  const put = (key, text) => files.set(key, { text, version: `v${++n}` });
  for (const [key, text] of Object.entries(files.start)) put(key, text);
  return {
    put,
    async readRole(id, role) { return files.get(`${id}:${role}`) || null; },
    async writeRole(id, role, text, { base = "" } = {}) {
      const key = `${id}:${role}`;
      if (base && base !== (files.get(key)?.version || "none")) throw Object.assign(new Error("changed"), { status: 409 });
      put(key, text);
      return { ok: true, version: files.get(key).version };
    },
  };
}
const textIn = async (handle) => (await handle.getFile()).text();

test("studio helper: a save is refused when another page wrote after this one looked, and the person can then keep theirs", async () => {
  const files = Object.assign(new Map(), { start: { "v:script": "first" } });
  const client = versionedClient(files);
  const helper = createStudioHelper({ client, getState: () => ({}), isDirty: () => false, loadScript() {} });
  const handle = helper.makeHandle("v");
  assert.equal(await textIn(handle), "first");
  await helper.writeHandle(handle, "mine");
  await helper.writeHandle(handle, "mine, longer"); // its own last save is no conflict
  await textIn(handle);
  client.put("v:script", "theirs");
  await assert.rejects(helper.writeHandle(handle, "mine again"), { status: 409 });
  assert.equal(files.get("v:script").text, "theirs");
  await helper.writeHandle(handle, "mine again"); // "Save mine"
  assert.equal(files.get("v:script").text, "mine again");
});

test("studio helper: a refusal stays a refusal when the file cannot be read again, and Save mine works once it was read", async () => {
  const files = Object.assign(new Map(), { start: { "v:script": "first" } });
  const client = versionedClient(files);
  const helper = createStudioHelper({ client, getState: () => ({}), isDirty: () => false, loadScript() {} });
  const handle = helper.makeHandle("v");
  await textIn(handle);
  client.put("v:script", "theirs");
  const read = client.readRole;
  client.readRole = async () => { throw new Error("gone"); };
  await assert.rejects(helper.writeHandle(handle, "mine"), { status: 409 });
  client.readRole = read;
  await assert.rejects(helper.writeHandle(handle, "mine"), { status: 409 }); // "Save mine", over words not read yet
  assert.equal(files.get("v:script").text, "theirs");
  await helper.writeHandle(handle, "mine"); // asked again, "Save mine"
  assert.equal(files.get("v:script").text, "mine");
});

test("studio helper: a prompter file that changes between the look and the save keeps the other words", async () => {
  const files = Object.assign(new Map(), { start: { "v:script": "first" } });
  const client = versionedClient(files);
  const read = client.readRole;
  client.readRole = async (id, role) => {
    const seen = await read(id, role);
    if (role === "prompter") client.put("v:prompter", "by hand");
    return seen;
  };
  const helper = createStudioHelper({ client, getState: () => ({}), isDirty: () => false, loadScript() {}, exportPrompter: () => "cues" });
  await helper.writeHandle(helper.makeHandle("v"), "second", { doc: {} });
  assert.equal(files.get("v:script").text, "second");
  assert.equal(files.get("v:prompter").text, "by hand");
});

test("studio helper: a new script never lands on one that appeared after the look", async () => {
  const files = Object.assign(new Map(), { start: {} });
  const client = versionedClient(files);
  let handle;
  const helper = createStudioHelper({ client, getState: () => ({}), isDirty: () => false, ...opener((opened) => { handle = opened; }) });
  assert.equal((await helper.onVideoSelect({ id: "v" })).action, "created");
  client.put("v:script", "theirs");
  await assert.rejects(helper.writeHandle(handle, "mine"), { status: 409 });
  assert.equal(files.get("v:script").text, "theirs");
});

test("the vendored helper client sends the version it is given, and tells a refusal by its status", async () => {
  const asked = [];
  let status = 200;
  const client = createHelperClient({ baseUrl: "http://helper", fetchImpl: async (url) => { asked.push(url); return new Response("{}", { status }); } });
  await client.writeRole("v", "script", "x", { base: "v1" });
  await client.writeRole("v", "script", "x");
  assert.deepEqual(asked, ["http://helper/api/videos/v/role/script?base=v1", "http://helper/api/videos/v/role/script"]);
  status = 409;
  await assert.rejects(client.writeRole("v", "script", "x", { base: "v1" }), { status: 409 });
});

test("a throwing listener cannot replay the active video after a helper restart", async t => {
  const polls = [], events = [];
  let activeReads = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = createHelperClient({
    fetchImpl: async (url, options) => {
      if (url.endsWith("/api/active")) {
        activeReads++;
        return Response.json({ id: "b" });
      }
      polls.push(JSON.parse(options.body).since);
      if (polls.length === 3) stop();
      return Response.json({ seq: 0, events: [] });
    },
  });
  const stop = client.subscribe(event => {
    events.push(event);
    throw new Error("Listener failed");
  }, { since: 8 });
  t.after(stop);
  await new Promise(setImmediate);
  t.mock.timers.runAll();
  await new Promise(setImmediate);
  assert.deepEqual(polls, [8, 0, 0]);
  assert.equal(activeReads, 1);
  assert.deepEqual(events, [{ type: "active-changed", videoId: "b", seq: 0 }]);
});
