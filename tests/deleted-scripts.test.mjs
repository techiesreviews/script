import { test } from "node:test";
import vm from "node:vm";
import { functionSource } from "./helpers.mjs";
import assert from "node:assert/strict";
import * as Doc from "../public/doc.js";
import { createLeftCopies, createSaving, tabLocks, underFreeName } from "../public/saving.js";
import { createDeletedScripts, RETENTION, trustedTime } from "../public/deleted-scripts.js";
import { createDrafts } from "../public/drafts.js";
import { fixture } from "./unsaved-controls.mjs";

const name = "beta.md", time = 1700000000000;
const restoredPattern = /^beta-restored-[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}\.md$/;
const file = (words = "first") => new File([words], name, { lastModified: time });
const missing = () => new DOMException("Gone", "NotFoundError");
const restoredDrafts = (m, n) => [...m.raw].filter(([key]) =>
  key.startsWith("tabDraft:restore") && key.endsWith(":" + n)).map(([, value]) => value).sort();

function setup() {
  const hooks = {}, locks = tabLocks(), attempts = [];
  const live = new Map([[name, file()]]), trash = new Map();
  const history = { name, browser: true, at: 123 };
  const db = new Map([["recent", [history]], ["broll:" + name, { name: "link" }], ["brollList:" + name, "shots"]]);
  const raw = new Map([["draft:" + name, "draft"], ["tabDraft:abc:" + name, "words"], ["tabDraft:abc:other.md", "leave"]]);
  function directory(files) {
    const writers = new Set();
    return {
      files,
      async *values() { for (const n of files.keys()) yield await this.getFileHandle(n); },
      async getFileHandle(n, { create } = {}) {
        if (create && files === live) {
          attempts.push(n);
          hooks.beforeCreate?.(n);
        }
        if (create && !files.has(n)) files.set(n, new File([], n));
        if (!files.has(n)) throw missing();
        const handle = {
          name: n, kind: "file", isSameEntry: async h => h.name === n,
          getFile: async () => {
            if (files === live && create && hooks.failNamed === "read") throw Error("Read after creation failed");
            return files.get(n);
          },
          async createWritable(options = {}) {
            if (writers.has(n)) throw new DOMException("Busy", "NoModificationAllowedError");
            if (!hooks.ignoresMode && options.mode === "exclusive" && !hooks.allowsTwo) {
              if (files === live) hooks.beforeLock?.(n);
              writers.add(n);
            }
            let pending;
            function failNamed(stage) {
              if (files !== live || hooks.failNamed !== stage) return;
              hooks.failed = (hooks.failed ?? 0) + 1;
              hooks.onFailure?.(n, pending);
              throw new DOMException("Full after create", "QuotaExceededError");
            }
            return {
              async write(bytes) {
                failNamed("write");
                await hooks.beforeWrite?.(n);
                if (hooks.writeQuota) throw new DOMException("Full", "QuotaExceededError");
                pending = new File([bytes], n);
              },
              async close() {
                failNamed("close");
                if (hooks.closeQuota) throw new DOMException("Full", "QuotaExceededError");
                files.set(n, hooks.badReadback ? file("wrong") : pending);
                writers.delete(n);
                hooks.afterClose?.(n);
              },
              async abort() { writers.delete(n); hooks.afterAbort?.(n); },
            };
          },
          async move(to, dest) {
            hooks.beforeMove?.();
            if (hooks.failMove || (hooks.renameOnly && files !== to.files)) throw Error("move failed");
            if (!files.has(n)) throw missing();
            assert.ok(!to.files.has(dest), "never overwrite an existing destination");
            to.files.set(dest, files.get(n));
            files.delete(n);
            hooks.afterMove?.();
          },
        };
        if (hooks.unsupported) delete handle.move;
        return handle;
      },
      async removeEntry(n) {
        if (hooks.cannotRemove) throw Error("Temporary cleanup failed");
        assert.ok(files === trash, "never permanently delete an active script");
        files.delete(n);
      },
    };
  }
  const dir = directory(live), holding = directory(trash), checks = directory(new Map());
  holding.getDirectoryHandle = async key => { assert.equal(key, "blank-check"); return checks; };
  const local = {
    keys: () => [...raw.keys()], read: key => raw.get(key) ?? null,
    write(key, value) { if (hooks.full || value === hooks.partial) throw Error("quota"); raw.set(key, value); },
    remove: key => raw.delete(key),
  };
  const idb = {
    async read(key) { hooks.beforeRead?.(key); return db.get(key); },
    async put(key, value) {
      if (hooks.full) throw Error("quota");
      db.set(key, value);
      if (key.startsWith("deletedScript:")) hooks.onRecord?.();
    },
    async erase(key) { db.delete(key); },
    async editRecent(change, pairs) {
      hooks.beforeHistory?.();
      if (hooks.full || hooks.historyQuota) throw Error("quota");
      for (const [key, , old] of pairs) {
        if ((db.get(key) ?? null) !== (old ?? null)) throw Error("changed");
      }
      const rows = change(db.get("recent"));
      for (const [k,v] of pairs) db.set(k,v);
      db.set("recent", rows);
    },
  };
  function restart(precision = 0, manager = locks) {
    return createDeletedScripts({ dir: async () => dir, holding: async () => holding, local, idb, locks: manager,
      precision, now: () => time, taken: async () => false, clock: async () => hooks.now ?? null });
  }
  const deleted = restart();
  const copies = createLeftCopies({ store: new Map(), dir: async () => dir, locks, hold: deleted.hold });
  const remove = async () => copies.remove(await copies.prepareRemoval((await copies.list())[0]));
  return { hooks, live, trash, db, raw, restart, deleted, remove, history, dir, attempts, locks, copies };
}

// Run New script through the real file creation and recovery code. A refused open
// can happen after another script opens while the browser is still making the file.
async function newBlank(m, { accept = true, locks = m.locks } = {}) {
  const state = {}, deleted = m.restart(0, locks);
  let clearing;
  const page = vm.createContext({
    Doc, state, browserSaving: true, scriptsDir: async () => m.dir, keepAsked: true, underFreeName,
    wordsKept: async () => true, nameTaken: async () => n => m.live.has(n), recovery: async () => deleted,
    copies: { ...m.copies, discard: (...args) => clearing = m.copies.discard(...args) },
    replaceScript: async (_, text, how) => {
      if (accept) Object.assign(state, how);
      return accept;
    },
    remember: async () => {}, renderTop() {}, renderAll() {}, renderDerived() {}, selectTitle() {},
  });
  vm.runInContext(["makeScript", "createBrowserScript"].map(functionSource).join("\n"), page);
  await page.makeScript(1);
  await clearing;
  return state;
}

function restartCopies(m) {
  return createLeftCopies({ store: new Map(), locks: m.locks, dir: async () => m.dir, hold: m.restart().hold });
}

async function newRows(m) {
  return (await restartCopies(m).list()).filter(row => row.name !== name);
}

for (const stage of ["write", "close"]) {
  test("New script recovers a failed " + stage + " after creating the named file", async t => {
    const m = setup();
    m.hooks.failNamed = stage;
    for (let i = 0; i < 2; i++) {
      const blank = await newBlank(m);
      assert.equal(blank.fresh, true);
    }
    const rows = await newRows(m);
    t.diagnostic(JSON.stringify({ stage, attempts: m.attempts, visible: rows.map(r => [r.name, r.file.size]), held: (await m.restart().list()).length }));
    assert.equal(m.hooks.failed, 2, "both errors occurred in scripts, after create");
    assert.equal(rows.length, 0, "no stranded blank on restart");
    assert.equal((await m.restart().list()).length, 2, "a rejected write never authorizes permanent removal");
    m.hooks.failNamed = null;
    const made = await newBlank(m);
    assert.equal(made.handle.name, "untitled-script.md");
    assert.equal(await m.live.get(made.handle.name).text(), made.blank);
  });
}

for (const stage of ["read", "write", "close"]) {
  test("a failed first edit with no recovery does not strand a new file on every automatic retry: " + stage, async t => {
    const m = setup();
    m.hooks.unsupported = true;
    const blank = await newBlank(m);
    assert.equal(blank.fresh, true);
    const script = {}, words = blank.blank + "Edited.\n";
    const saving = createSaving({
      script, editor: { ready: () => true, doc: () => blank.doc, text: () => words, dirty: () => words !== script.savedText, paused: () => false },
      files: {}, drafts: { del: key => m.raw.delete(key) }, clock: { cancel() {}, later() {} },
      browser: {
        name: async () => Doc.scriptFileName("", blank.doc, n => m.live.has(n)),
        create: m.copies.create, discard: m.copies.discard,
      },
      on: { status() {}, done() {}, renamed: (_, __, { place }) => place(), placed() {} },
    });
    saving.open({ name: blank.name, blankKey: blank.blankKey, savedText: blank.blank });
    script.blank = blank.blank;
    m.hooks.failNamed = stage;
    for (let i = 0; i < 3; i++) {
      saving.flush();
      await saving.idle();
      assert.ok(script.saveError);
      assert.equal(script.savedText, blank.blank);
    }
    const rows = await newRows(m);
    t.diagnostic(JSON.stringify({ stage, noRecovery: true, attempts: m.attempts, visible: rows.map(r => [r.name, r.file.size]) }));
    assert.equal(rows.length, 1, "an uncertain file stays visible but leaving again must not create duplicates");
    m.hooks.failNamed = null;
    await saving.save();
    assert.equal(script.savedText, words);
    assert.equal(await m.live.get(script.name).text(), words);
    assert.equal((await newRows(m)).length, 2, "the failed path is never overwritten");
    const copies = restartCopies(m);
    await assert.rejects(copies.remove(await copies.prepareRemoval(rows[0])), { name: "NotSupportedError" });
    assert.equal(await m.live.get(rows[0].name).text(), "");
  });
}

test("the first edit never overwrites words that arrived while the browser opened the new file", async () => {
  const m = setup(), n = "untitled-script.md";
  m.hooks.unsupported = true;
  const blank = await newBlank(m);
  m.hooks.beforeCreate = key => m.live.set(key, new File(["Other tab"], key));
  const script = {}, words = blank.blank + "My edit.\n";
  const saving = createSaving({
    script, editor: { ready: () => true, doc: () => blank.doc, text: () => words, dirty: () => words !== script.savedText, paused: () => false },
    files: {}, drafts: { del: key => m.raw.delete(key) }, clock: { cancel() {}, later() {} },
    browser: { name: async () => n, create: m.copies.create },
    on: { status() {}, done() {}, renamed: (_, __, { place }) => place(), placed() {} },
  });
  saving.open({ name: n, blankKey: blank.blankKey, savedText: blank.blank });
  script.blank = blank.blank;
  saving.flush();
  await saving.idle();
  assert.equal(await m.live.get(n).text(), "Other tab");
  assert.ok(script.saveError);
  assert.equal(script.handle, null);
  assert.equal(script.savedText, blank.blank);
});

test("an unwritten blank stays visible if another tab claims the name or a read fails", async () => {
  for (const reason of ["draft", "link", "list", "new draft", "read failed", "busy", "full"]) {
    const m = setup(), n = "untitled-script.md";
    m.hooks.failNamed = "write";
    m.hooks.onFailure = () => {
      if (reason === "draft") m.raw.set("tabDraft:other:" + n, "other draft");
      if (reason === "link") m.db.set("broll:" + n, { name: "other list" });
      if (reason === "list") m.db.set("brollList:" + n, "shots");
      if (reason === "busy") m.copies.open(n);
      if (reason === "read failed") m.hooks.beforeRead = () => { throw Error("unavailable"); };
      if (reason === "new draft") m.hooks.onRecord = () => m.raw.set("draft:" + n, "another draft");
      if (reason === "full") m.hooks.full = true;
    };
    await newBlank(m);
    await m.copies.open(null);
    assert.equal(m.hooks.failed, 1, reason);
    assert.equal((await newRows(m))[0]?.name, n, reason);
    assert.equal((await m.deleted.list()).length, 0, reason);
    if (reason === "new draft") assert.equal(m.raw.get("draft:" + n), "another draft");
  }
});

test("a failed browser write releases its writer before trying recovery", async () => {
  const m = setup(), n = "untitled-script.md";
  m.hooks.failNamed = "write";
  let released = false;
  m.hooks.afterAbort = key => { if (key === n) released = true; };
  m.hooks.beforeLock = key => { if (key === n && !released) throw Error("Writer still active"); };
  await newBlank(m);
  assert.equal(released, true);
  assert.equal((await newRows(m)).length, 0);
});

test("a replacement or uncertain write result stays visible after creation fails", async () => {
  for (const outcome of ["replacement", "edited", "committed"]) {
    const m = setup(), n = "untitled-script.md";
    m.hooks.failNamed = "close";
    m.hooks.onFailure = (key, pending) => {
      if (outcome === "replacement") m.live.set(key, new File([], key, { lastModified: 1 }));
      else m.live.set(key, outcome === "edited" ? new File(["Edited"], key) : pending);
    };
    await newBlank(m);
    assert.equal(m.hooks.failed, 1);
    assert.deepEqual((await newRows(m)).map(r => r.name), [n]);
    assert.deepEqual(await m.deleted.list(), []);
    assert.equal(await m.live.get(n).text(), outcome === "replacement" ? "" : outcome === "edited" ? "Edited" : "# Untitled script\n\n\n");
  }
});

test("storage filling after New leaves each copy visible until Delete can recover it", async t => {
  const m = setup();
  for (let i = 0; i < 2; i++) {
    const blank = await newBlank(m);
    m.hooks.full = true;
    const n = blank.handle.name;
    assert.equal(await m.copies.discard(n, blank.blank, blank.handle), false);
    assert.equal(await m.live.get(n).text(), blank.blank);
    const deferred = await newBlank(m);
    assert.equal(deferred.fresh, true, "while full, another New does not create a file");
    assert.equal((await newRows(m)).length, i + 1);
    m.hooks.full = false;
  }
  const rows = await newRows(m);
  t.diagnostic(JSON.stringify({ afterSpaceReturns: rows.map(r => r.name) }));
  for (const row of rows) {
    const copies = restartCopies(m);
    const held = await copies.remove(await copies.prepareRemoval(row));
    assert.ok(held.id);
  }
  assert.equal((await newRows(m)).length, 0);
  assert.equal((await m.restart().list()).length, 2);
  assert.equal(await m.live.get(name).text(), "first");
});

test("losing recovery after creation never hides a blank and keeps its B-roll and draft", async () => {
  const m = setup(), blank = await newBlank(m), n = blank.handle.name;
  m.hooks.unsupported = true;
  m.raw.set("draft:" + n, "keep words");
  m.db.set("brollList:" + n, "keep shots");
  assert.equal(await m.copies.discard(n, blank.blank, blank.handle), false);
  assert.equal((await newBlank(m)).fresh, true);
  const copies = restartCopies(m), rows = await newRows(m);
  assert.equal(rows.length, 1);
  const chosen = await copies.prepareRemoval(rows[0]);
  await assert.rejects(copies.remove(chosen), { name: "NotSupportedError" });
  assert.equal(await m.live.get(n).text(), blank.blank);
  assert.equal(m.raw.get("draft:" + n), "keep words");
  assert.equal(m.db.get("brollList:" + n), "keep shots");
  m.hooks.unsupported = false;
  const item = await copies.remove(chosen);
  const restored = await m.restart().restore(item.id);
  assert.deepEqual(restoredDrafts(m, restored), ["keep words"]);
  assert.equal(m.db.get("brollList:" + restored), "keep shots");
});

for (const reason of ["no locks", "unsupported", "ignoresMode", "allowsTwo", "full", "writeQuota", "closeQuota", "failMove", "renameOnly", "unreadable"]) {
  test("New script never creates an uncollectable blank with " + reason, async () => {
    const m = setup(), locks = reason === "no locks" ? null : m.locks;
    if (reason === "unreadable") m.hooks.beforeRead = () => { throw Error("unavailable"); };
    else m.hooks[reason] = true;
    const before = [...m.db], files = [...m.live];
    const state = await newBlank(m, { locks });
    assert.deepEqual(m.attempts, [], "no empty file even briefly in the scripts folder");
    assert.equal(state.fresh, true);
    assert.equal(state.blank, Doc.serialize(state.doc));
    await newBlank(m, { locks, accept: false });
    assert.deepEqual([...m.live], files);
    assert.deepEqual([...m.db], before);
    assert.equal(m.raw.get("draft:" + name), "draft");
  });
}

test("leftover check files never block a later New script or become recovery entries", async () => {
  const m = setup();
  for (const n of ["blank-check-a", "blank-check-b"]) m.trash.set(n, new File([], n));
  assert.equal((await newBlank(m)).handle?.name, "untitled-script.md");
  assert.deepEqual([...m.trash.keys()], ["blank-check-a", "blank-check-b"]);
  assert.deepEqual(await m.deleted.list(), []);
});

test("a refused check cleanup stays out of Deleted scripts and never piles up files", async () => {
  const m = setup();
  m.hooks.cannotRemove = true;
  for (let i = 0; i < 3; i++) {
    assert.equal((await newBlank(m)).fresh, true);
    assert.deepEqual(await m.deleted.list(), []);
    assert.equal(m.trash.size, 1);
  }
  m.hooks.cannotRemove = false;
  assert.ok((await newBlank(m)).handle);
  assert.equal(m.trash.size, 0);
});

test("a refused New script goes to Deleted scripts only if still unchanged", async () => {
  for (const change of [false, true]) {
    const m = setup(), n = "untitled-script.md";
    if (change) m.hooks.afterClose = key => { if (key === n) m.live.set(n, new File(["Edited"], n)); };
    await newBlank(m, { accept: false });
    assert.deepEqual(m.attempts, [n]);
    const items = await m.deleted.list();
    if (change) {
      assert.equal(await m.live.get(n).text(), "Edited");
      assert.deepEqual(items, []);
    } else {
      assert.equal(m.live.has(n), false);
      assert.deepEqual(items.map(i => i.name), [n]);
    }
  }
});

test("a blank already gone leaves its drafts and B-roll reserved for the original script", async () => {
  const m = setup(), handle = await m.dir.getFileHandle(name);
  m.live.delete(name);
  assert.equal(await m.copies.discard(name, "", handle), true);
  assert.equal(m.raw.get("draft:" + name), "draft");
  assert.equal(m.db.get("brollList:" + name), "shots");
  const page = vm.createContext({
    state: {}, SAMPLE: { name: "demo.md" }, recentScripts: async () => [], copies: m.copies,
    keyed: fn => fn(), idbLinkedNames: () => [...m.db.keys()].filter(k => k.startsWith("broll:")).map(k => k.slice(6)),
    LS: "", listKey: n => "brollList:" + n, localStorage: { length: 0 }, saving: { drafts: { all: () => [] } },
  });
  vm.runInContext(functionSource("nameTaken"), page);
  assert.equal((await page.nameTaken())(name), true, "a new script cannot inherit the old link");
});

for (const path of ["unused blank", "export", "later listing"]) {
  async function cleanup(m) {
    const handle = await m.dir.getFileHandle(name);
    if (path === "unused blank") return m.copies.discard(name, "", handle);
    if (path === "later listing") await m.copies.open(name);
    await m.copies.afterMove(name, "first", handle);
    if (path === "later listing") {
      assert.ok(m.live.has(name), "another tab is still using the copy");
      await m.copies.open(null);
      await m.copies.list();
    }
  }
  function original() {
    const m = setup();
    if (path === "unused blank") m.live.set(name, file(""));
    // Model a browser that allows permanent removal, so a fallback would lose the file.
    m.dir.removeEntry = async n => m.live.delete(n);
    const page = vm.createContext({
      state: {}, places: [], asides: [], keyFor: (_, n) => n, sameFile: (a, b) => a.isSameEntry(b),
      recovery: async () => m.deleted, showDeleted: visible => { m.visible = visible; },
      checkDeletedScripts: id => { m.expiry = id; },
    });
    vm.runInContext(["displayName", "nameShared", "holdBrowserScript"].map(functionSource).join("\n"), page);
    m.copies = createLeftCopies({ store: new Map(), dir: async () => m.dir, locks: m.locks, hold: page.holdBrowserScript });
    return m;
  }
  test("automatic cleanup restores the " + path + " with its drafts, replies and B-roll", async () => {
    const m = original();
    const reply = JSON.stringify({ text: null, asks: [{ status: "answered", answer: { kind: "note", text: "Check this" } }] });
    m.raw.set("tabDraft:agent:" + name, reply);
    await cleanup(m);
    const items = await m.restart().list();
    assert.equal(items.length, 1, "one script in Deleted scripts");
    assert.equal(m.visible, true);
    assert.equal(m.expiry, items[0].id);
    assert.equal(m.live.has(name), false);
    assert.deepEqual(m.copies.names(), []);
    assert.equal(m.db.get("brollList:" + name), null);
    m.live.set(name, file("replacement"));
    const restored = await m.restart().restore(items[0].id);
    assert.equal(await m.live.get(name).text(), "replacement");
    assert.equal(await m.live.get(restored).text(), path === "unused blank" ? "" : "first");
    assert.deepEqual(restoredDrafts(m, restored), ["draft", "words", reply].sort());
    assert.equal(m.db.get("brollList:" + restored), "shots");
  });
  test("automatic cleanup leaves the " + path + " intact when holding fails", async () => {
    for (const reason of ["full", "unsupported", "failMove"]) {
      const m = original(), before = m.live.get(name);
      m.hooks[reason] = true;
      await cleanup(m);
      assert.equal(m.live.get(name), before, reason);
      assert.equal(m.trash.size, 0);
      assert.deepEqual(m.copies.names(), [], "failed recovery leaves the script visible");
      assert.equal(m.raw.get("draft:" + name), "draft");
      assert.equal(m.db.get("brollList:" + name), "shots");
      assert.deepEqual(m.db.get("recent"), [m.history]);
    }
  });
  test("automatic cleanup checks the " + path + " again after saving the recovery record", async () => {
    const m = original();
    m.hooks.beforeRead = key => { if (key.startsWith("deletedScript:")) m.live.set(name, file("other")); };
    await cleanup(m);
    assert.equal(await m.live.get(name)?.text(), "other");
    assert.equal(m.trash.size, 0);
    assert.equal(m.raw.get("draft:" + name), "draft");
  });
}

test("automatic cleanup refuses a different handle with the same name and words", async () => {
  for (const operation of ["discard", "afterMove"]) {
    const m = setup();
    m.dir.removeEntry = async n => m.live.delete(n);
    const old = { name, isSameEntry: async () => false };
    await m.copies[operation](name, "first", old);
    assert.equal(await m.live.get(name)?.text(), "first");
    assert.equal(m.trash.size, 0);
    assert.deepEqual(m.copies.names(), []);
  }
});

test("export never queues a different file for cleanup when its name is busy", async () => {
  const m = setup();
  await m.copies.open(name);
  await m.copies.afterMove(name, "first", { name, isSameEntry: async () => false });
  await m.copies.open(null);
  assert.deepEqual((await m.copies.list()).map(r => r.name), [name]);
  assert.equal(m.trash.size, 0);
});

test("Delete names an unsaved note and a retry restores the reply with the unchanged script", async () => {
  const m = setup(), chosen = await m.copies.prepareRemoval((await m.copies.list())[0]);
  m.raw.clear();
  const note = { text: null, asks: [{ status: "answered", answer: { kind: "note", text: "Check this" } }] };
  const kept = { handle: chosen.handle, writes: Promise.resolve(false) };
  const page = vm.createContext({
    copies: m.copies, deleting: [], keptFor: async () => kept, persistKept: () => false,
    holdOpen() {}, renderKept() {}, dropKept() {}, lastHandle: null, nameShared: async () => false, saving: { idle() {} },
  });
  vm.runInContext(functionSource("deleteBrowserScript"), page);
  await assert.rejects(page.deleteBrowserScript(chosen), { name: "UnsavedAnswer" });
  assert.equal(m.trash.size, 0);
  page.persistKept = () => m.raw.set("tabDraft:abc:" + name, JSON.stringify(note));
  const item = await page.deleteBrowserScript(chosen);
  const restored = await m.restart().restore(item.id);
  const key = "tabDraft:restore" + item.id.replaceAll("-", "") + "-0:" + restored;
  assert.deepEqual(JSON.parse(m.raw.get(key)), note);
  assert.equal(await m.live.get(restored).text(), "first");
});

test("Delete cannot interrupt a B-roll picture write and Restore keeps the finished picture", async () => {
  const m = setup(), key = "brollList:" + name;
  const picture = "B1 | River | data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  await m.locks.request("script-editor:broll:" + name, { mode: "exclusive" }, async () => {
    await assert.rejects(m.remove(), /In use elsewhere/);
    assert.ok(m.live.has(name));
    assert.equal(m.trash.size, 0);
    m.db.set(key, picture);
  });
  const item = await m.remove();
  const restored = await m.restart().restore(item.id);
  assert.equal(m.db.get("brollList:" + restored), picture);
  assert.equal(await m.live.get(restored).text(), "first");
});

// Recreate the browser inventory and Recents after a reload, keeping only persisted data.
function reload(m) {
  const copies = createLeftCopies({ store: new Map(), dir: async () => m.dir });
  const read = async key => m.db.get(key);
  const ctx = vm.createContext({
    copies, browserSaving: true, idbGet: read, idbRead: read, recovery: async () => m.restart(),
    idbSet: async (key, value) => { m.db.set(key, value); return true; },
    recentQueue: Promise.resolve(), asides: [], lastHandle: null,
    state: {}, store: new Map(), SAMPLE: { name: "demo.md" }, keyed: fn => fn(), idbLinkedNames: async () => [],
    saving: { drafts: { all: () => [] } }, LS: "script-editor:", listKey: n => "brollList:" + n,
    localStorage: { length: 0 },
  });
  vm.runInContext(["storedRecent", "browserScripts", "recentScripts", "updateRecent", "nameTaken", "displayName", "scriptList"].map(functionSource).join("\n"), ctx);
  return ctx;
}

for (const reason of ["writeQuota", "closeQuota", "historyQuota", "failed write"]) {
  test(reason + " keeps an unfinished blank out of Recents without freeing its name", async () => {
    const m = setup();
    if (reason === "historyQuota") m.live.set(name, file(""));
    const item = await m.remove();
    if (reason === "failed write") m.hooks.beforeWrite = () => { throw Error("offline"); };
    else m.hooks[reason] = true;
    await assert.rejects(m.restart().restore(item.id), /Full|quota|offline/);
    const [path] = m.attempts;
    assert.equal(m.live.get(path).size, 0);
    const page = reload(m);
    assert.deepEqual(Array.from(await page.recentScripts(), r => r.name), []);
    assert.equal((await page.scriptList()).recent.length, 0);
    assert.ok((await page.nameTaken())(path.toUpperCase()));
    await assert.rejects(page.copies.create(path, "new words"), { taken: true });
    assert.equal((await m.restart().list())[0].id, item.id);
    assert.ok(m.trash.has(item.id));
    delete m.hooks.beforeWrite;
    delete m.hooks[reason];
    const restored = await m.restart().restore(item.id);
    assert.notEqual(restored, path);
    m.db.set("recent", []); // An intentionally blank restore still belongs in the inventory.
    assert.deepEqual(Array.from(await reload(m).recentScripts(), r => r.name), [restored]);
    assert.equal(await m.live.get(restored).text(), reason === "historyQuota" ? "" : "first");
    assert.deepEqual(restoredDrafts(m, restored), ["draft", "words"]);
    assert.equal(m.db.get("brollList:" + restored), "shots");
    m.live.set(path, new File(["another tab"], path));
    assert.ok((await reload(m).recentScripts()).some(row => row.name === path));
    assert.equal(await m.live.get(path).text(), "another tab");
  });
}

test("a refused creation cannot hide a future blank at the unused name", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.beforeCreate = () => { throw Error("creation refused"); };
  await assert.rejects(m.restart().restore(item.id), /creation refused/);
  const [path] = m.attempts;
  assert.ok(!m.live.has(path));
  m.live.set(path, new File([], path));
  assert.equal((await reload(m).recentScripts())[0]?.name, path);
});

test("an offline restore check still lets other files enter and leave history", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.writeQuota = true;
  await assert.rejects(m.restart().restore(item.id), { name: "QuotaExceededError" });
  const page = reload(m);
  page.recovery = async () => { throw Error("offline"); };
  assert.equal((await page.recentScripts())[0].name, m.attempts[0]);
  const disk = { name: "disk.md", handle: { name: "disk.md" } };
  await page.updateRecent(rows => [disk, ...rows]);
  assert.deepEqual(Array.from(m.db.get("recent"), r => r.name), [disk.name]);
  assert.deepEqual(Array.from(await page.recentScripts(), r => r.name), [disk.name, m.attempts[0]]);
  await page.updateRecent(rows => rows.filter(r => r.name !== disk.name));
  assert.equal(m.db.get("recent").length, 0);
  assert.equal((await reload(m).recentScripts()).length, 0);
});

test("another tab writes during the check for an unfinished blank", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.closeQuota = true;
  await assert.rejects(m.restart().restore(item.id), { name: "QuotaExceededError" });
  const [path] = m.attempts;
  m.hooks.beforeRead = key => {
    if (key === "pendingRestore:" + path) m.live.set(path, new File(["new words"], path));
  };
  const [row] = await reload(m).recentScripts();
  assert.equal(row.name, path);
  assert.equal(await row.file.text(), "new words");
});

for (const detail of ["draft", "broll", "brollList", "recent"]) {
  test("a blank with another tab's " + detail + " stays visible", async () => {
    const m = setup(), item = await m.remove();
    m.hooks.writeQuota = true;
    await assert.rejects(m.restart().restore(item.id), { name: "QuotaExceededError" });
    const [path] = m.attempts;
    if (detail === "recent") m.db.set("recent", [{ browser: true, name: path }]);
    else if (detail === "draft") m.raw.set("tabDraft:abc:" + path, "another draft");
    else m.db.set(detail + ":" + path, "other shots");
    assert.equal((await reload(m).recentScripts())[0].name, path);
  });
}

test("untracked blank scripts and a competing tab's words remain visible after failed restoration", async () => {
  const m = setup(), item = await m.remove();
  const blank = "beta-restored-" + crypto.randomUUID().replaceAll("-", "") + ".md";
  m.live.set(blank, new File([], blank));
  m.live.set(name, file(""));
  m.hooks.writeQuota = true;
  await assert.rejects(m.restart().restore(item.id), { name: "QuotaExceededError" });
  const [path] = m.attempts;
  m.live.set(path, new File(["new words"], path));
  m.raw.set("draft:" + path, "their draft");
  m.db.set("brollList:" + path, "their shots");
  const names = Array.from(await reload(m).recentScripts(), r => r.name);
  assert.deepEqual(names.sort(), [blank, name, path].sort());
  assert.equal(m.raw.get("draft:" + path), "their draft");
  assert.equal(m.db.get("brollList:" + path), "their shots");
});

for (const action of ["discard", "save"]) {
  test(action + " retires a recovered draft without querying another tab's locks", async () => {
    const m = setup();
    m.raw.delete("draft:" + name);
    m.raw.set("tabDraft:abc:" + name, JSON.stringify({ text: "unsaved", at: 2 }));
    const item = await m.remove();
    const key = await m.restart().restore(item.id);
    const store = {
      keys: prefix => [...m.raw.keys()].filter(k => k.startsWith(prefix)),
      get: k => JSON.parse(m.raw.get(k) ?? "null"),
      set: (k, draft) => m.raw.set(k, JSON.stringify(draft)), del: k => m.raw.delete(k),
    };
    const open = tab => createDrafts({ store, tab, gone: async () => false });
    const drafts = open("editor");
    const live = "tabDraft:restore123-1:" + key;
    store.set(live, { text: "another tab", at: 1 });
    const copy = drafts.offer(key, "first");
    assert.equal(copy.draft.text, "unsaved");
    if (action === "discard") drafts.discard(copy);
    else {
      drafts.restore(copy);
      drafts.keep(key, copy.draft);
      drafts.wrote(key, copy.draft.text);
    }
    drafts.keep(key, { text: "newer" });
    drafts.wrote(key, "newer");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(m.raw.has(copy.id), false);
    assert.equal(open("another").offer(key, "newer").draft.text, "another tab");
    assert.equal(store.get(live).text, "another tab");
  });
}

for (const [label, words] of [["identical replacement", "first"], ["outside writer after final check", "other"]]) {
  test(label + " remains recoverable with its metadata", async () => {
    const m = setup();
    m.hooks.beforeMove = () => m.live.set(name, file(words));
    const item = await m.remove();
    assert.equal(await m.trash.get(item.id).text(), words);
    assert.ok(!m.live.has(name));
    assert.deepEqual(m.db.get("recent"), []);
    assert.equal(m.raw.has("draft:" + name), false);
    assert.equal(m.db.get("brollList:" + name), null);
    delete m.hooks.beforeMove;
    const recovery = m.restart();
    assert.equal((await recovery.list())[0].id, item.id);
    const restored = await recovery.restore(item.id);
    assert.match(restored, restoredPattern);
    assert.deepEqual(m.attempts, [restored]);
    assert.ok(!m.live.has(name));
    assert.equal(await m.live.get(restored).text(), words);
    assert.deepEqual(m.db.get("recent"), [{ ...m.history, name: restored }]);
    assert.deepEqual(m.db.get("broll:" + restored), { name: "link" });
    assert.equal(m.db.get("brollList:" + restored), "shots");
    assert.deepEqual(restoredDrafts(m, restored), ["draft", "words"]);
    assert.equal(m.raw.get("tabDraft:abc:other.md"), "leave");
    assert.deepEqual(await recovery.list(), []);
    assert.equal(await m.trash.get(item.id).text(), words);
    await assert.rejects(recovery.restore(item.id));
  });
}

for (const words of ["", "outside"]) {
  test("a late " + (words ? "nonempty" : "zero-byte") + " file at the old name stays untouched", async () => {
    const m = setup(), item = await m.remove();
    const rival = file(words);
    m.hooks.beforeCreate = () => m.live.set(name, rival);
    const restored = await m.restart().restore(item.id);
    assert.match(restored, restoredPattern);
    assert.deepEqual(m.attempts, [restored]);
    assert.equal(m.live.get(name), rival);
    assert.equal(await m.live.get(name).text(), words);
    assert.equal(await m.live.get(restored).text(), "first");
    assert.deepEqual(restoredDrafts(m, name), []);
    assert.equal(m.db.get("brollList:" + name), null);
    assert.ok(!m.db.get("recent").some(r => r.name === name));
  });
}

test("long Unicode titles keep their extension and fit without splitting characters", async () => {
  const m = setup(), item = await m.remove();
  m.db.get("deletedScript:" + item.id).name = "Film 🎥".repeat(35) + ".markdown";
  const restored = await m.restart().restore(item.id);
  assert.match(restored, /^Film 🎥.*-restored-[0-9a-f]{32}\.markdown$/u);
  assert.ok(Buffer.byteLength(restored) <= 255);
  assert.ok(restored.slice(0, -".markdown".length).length <= 100);
  assert.equal(Buffer.from(restored).toString(), restored);
  assert.equal(JSON.parse(m.raw.get("restoredTitle:" + restored)), "Film 🎥".repeat(35) + ".markdown");
});

test("a replacement and its own metadata survive deletion cleanup and restore", async () => {
  const m = setup();
  m.hooks.afterMove = () => {
    m.live.set(name, file("replacement"));
    m.raw.set("draft:" + name, "new draft");
    m.db.set("brollList:" + name, "new shots");
    m.db.set("recent", [{name, browser:true, at:456}]);
  };
  const item = await m.remove();
  delete m.hooks.afterMove;
  const restored = await m.restart().restore(item.id);
  assert.notEqual(restored, name);
  assert.equal(await m.live.get(name).text(), "replacement");
  assert.equal(await m.live.get(restored).text(), "first");
  assert.equal(m.raw.get("draft:" + name), "new draft");
  assert.deepEqual(restoredDrafts(m, restored), ["draft", "words"]);
  assert.equal(m.db.get("brollList:" + name), "new shots");
  assert.equal(m.db.get("brollList:" + restored), "shots");
  assert.ok(m.db.get("recent").some(r => r.name === name && r.at === 456));
});

for (const reason of ["unsupported", "full", "failMove", "ignoresMode", "allowsTwo"]) {
  test(reason + " before move leaves the original intact", async () => {
    const m = setup();
    m.hooks[reason] = true;
    if (["ignoresMode", "allowsTwo", "unsupported"].includes(reason)) {
      await assert.rejects(m.remove(), { name: "NotSupportedError" });
    } else await assert.rejects(m.remove());
    assert.equal(await m.live.get(name).text(), "first");
    assert.equal(m.raw.get("draft:" + name), "draft");
    assert.equal(m.db.get("brollList:" + name), "shots");
    assert.deepEqual(await m.restart().list(), []);
  });
}

test("a crash just after moving and a full disk on restore leave a recoverable file", async () => {
  const m = setup();
  m.hooks.afterMove = () => { throw Error("crash"); };
  const recovered = await m.remove();
  delete m.hooks.afterMove;
  const [item] = await m.restart().list();
  assert.deepEqual(recovered, item);
  assert.equal(await m.trash.get(item.id).text(), "first");
  m.hooks.full = true;
  await assert.rejects(m.restart().restore(item.id));
  assert.equal((await m.restart().list()).length, 1);
  m.hooks.full = false;
  const restored = await m.restart().restore(item.id);
  assert.equal(await m.live.get(restored).text(), "first");
  assert.deepEqual(restoredDrafts(m, restored), ["draft", "words"]);
});

test("expiry uses only a held id and 30 trusted days, never a reused name or the device clock", async () => {
  const m = setup(), item = await m.remove();
  m.live.set(name, file("new"));
  const d = m.restart();
  for (const now of [null, time, time - RETENTION, time + RETENTION - 1]) {
    m.hooks.now = now;
    await d.expire();
    assert.ok(m.trash.has(item.id));
  }
  m.hooks.now = time + RETENTION;
  m.hooks.full = true;
  await assert.rejects(d.expire(), /quota/);
  assert.ok(m.trash.has(item.id));
  m.hooks.full = false;
  await d.expire();
  assert.ok(!m.trash.has(item.id));
  assert.equal(await m.live.get(name).text(), "new");
});

test("an offline, cached or skewed date never advances expiry", async () => {
  const reply = (date, age) => async () => new Response(null, {headers:{date:new Date(date).toUTCString(), ...(age === undefined ? {} : { age })}});
  assert.equal(await trustedTime(reply(time), time), time);
  assert.equal(await trustedTime(reply(time, "0"), time), time);
  assert.equal(await trustedTime(reply(time, "1"), time), null);
  assert.equal(await trustedTime(reply(time, "0"), time + RETENTION), null);
  assert.equal(await trustedTime(async () => { throw Error("offline"); }, time), null);
});

test("later writes to the old keys survive even before a replacement file appears", async () => {
  const m = setup();
  m.hooks.beforeMove = () => {
    m.raw.set("draft:" + name, "new draft");
    m.db.set("broll:" + name, { name: "new link" });
    m.db.set("brollList:" + name, "new list");
    m.db.set("recent", [{ name, at: 777, browser: true }]);
  };
  const item = await m.remove();
  delete m.hooks.beforeMove;
  assert.equal(m.raw.get("draft:" + name), "new draft");
  assert.deepEqual(m.db.get("broll:" + name), { name: "new link" });
  assert.equal(m.db.get("brollList:" + name), "new list");
  assert.equal(m.db.get("recent")[0].at, 777);
  const restored = await m.restart().restore(item.id);
  assert.notEqual(restored, name);
  assert.equal(m.db.get("brollList:" + restored), "shots");
});

test("a replacement between close and readback keeps its own words and the recovery record", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.afterClose = n => {
    m.live.set(n, file("competitor"));
    m.db.set("brollList:" + n, "new shots");
    m.raw.set("draft:" + n, "their draft");
  };
  await assert.rejects(m.restart().restore(item.id));
  assert.equal((await m.restart().list())[0].id, item.id);
  assert.equal(await m.trash.get(item.id).text(), "first");
  const [intercepted] = m.attempts;
  assert.match(intercepted, restoredPattern);
  assert.equal(await m.live.get(intercepted).text(), "competitor");
  assert.equal(m.raw.get("draft:" + intercepted), "their draft");
  assert.equal(m.db.get("brollList:" + intercepted), "new shots");
  delete m.hooks.afterClose;
  const restored = await m.restart().restore(item.id);
  assert.notEqual(restored, intercepted);
  assert.equal(await m.live.get(intercepted).text(), "competitor");
  assert.equal(await m.live.get(restored).text(), "first");
  assert.equal(m.db.get("brollList:" + restored), "shots");
  assert.deepEqual(restoredDrafts(m, restored), ["draft", "words"]);
});

test("the HTTP date has only second precision so it cannot start the timer early", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.now = time;
  await m.restart(1000).expire();
  m.hooks.now = time + RETENTION;
  await m.restart(1000).expire();
  assert.ok(m.trash.has(item.id));
  m.hooks.now += 1000;
  await m.restart(1000).expire();
  assert.ok(!m.trash.has(item.id));
});

test("if a move finishes before reporting an error, the row can still offer Undo", async () => {
  const m = setup();
  m.hooks.afterMove = () => { throw Error("move response lost"); };
  const removed = await m.remove();
  assert.equal(removed.id, (await m.restart().list())[0].id);
});

test("a private file with a missing record can be restored but never expires", async () => {
  const m = setup(), item = await m.remove();
  m.db.delete("deletedScript:" + item.id);
  const recovery = m.restart();
  assert.equal((await recovery.list())[0]?.id, item.id);
  m.hooks.now = time;
  await recovery.expire();
  m.hooks.now += 2 * RETENTION;
  await recovery.expire();
  assert.ok(m.trash.has(item.id));
  const recovered = await recovery.restore(item.id);
  assert.match(recovered, /\.md$/);
  assert.equal(await m.live.get(recovered).text(), "first");
});

test("reusing a name and deleting it again gives each file its own deadline", async () => {
  const m = setup(), first = await m.remove();
  m.hooks.now = time;
  await m.deleted.expire();
  m.live.set(name, file("two"));
  const second = await m.remove();
  m.hooks.now = time + RETENTION;
  await m.restart().expire();
  assert.ok(!m.trash.has(first.id));
  assert.equal(await m.trash.get(second.id).text(), "two");
  assert.equal((await m.restart().list()).length, 1);
});

test("list undated files last and hide recovery once all copies are restored", async () => {
  const m = setup();
  assert.equal(await m.deleted.hasDeleted(), false);
  const first = await m.remove();
  m.db.delete("deletedScript:" + first.id);
  m.live.set(name, file("two"));
  const second = await m.remove();
  assert.deepEqual((await m.deleted.list()).map(x => x.id), [second.id, first.id]);
  await m.deleted.restore(first.id);
  assert.equal(await m.deleted.hasDeleted(), true);
  await m.deleted.restore(second.id);
  assert.equal(await m.deleted.hasDeleted(), false);
});

test("a draft quota failure keeps the archive and retries without clearing any key", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.partial = "words";
  await assert.rejects(m.restart().restore(item.id));
  assert.ok(m.trash.has(item.id));
  const [partial] = m.attempts;
  assert.deepEqual(restoredDrafts(m, partial), ["draft"]);
  assert.equal((await m.restart().list())[0].id, item.id);
  delete m.hooks.partial;
  const fresh = await m.restart().restore(item.id);
  assert.notEqual(fresh, partial);
  assert.deepEqual(restoredDrafts(m, fresh), ["draft", "words"]);
});

test("starting one item's clock cannot expire other files on the Delete click", async () => {
  const m = setup(), first = await m.remove();
  m.hooks.now = time;
  await m.deleted.expire();
  m.live.set(name, file("two"));
  const second = await m.remove();
  m.hooks.now += RETENTION;
  await m.deleted.expire(second.id);
  assert.ok(m.trash.has(first.id));
  assert.equal(m.db.get("deletedScript:" + second.id).since, m.hooks.now);
});

test("a competing file created at the last open wins the name, even without editor locks", async () => {
  const m = setup(), item = await m.remove();
  let intercepted;
  m.hooks.beforeLock = n => {
    if (intercepted) return;
    intercepted = n;
    m.live.set(n, file("competitor"));
    m.raw.set("draft:" + n, "their draft");
    m.db.set("recent", [{ name: n, at: 777, browser: true }]);
    m.db.set("brollList:" + n, "their shots");
  };
  const fresh = await m.restart().restore(item.id);
  assert.deepEqual(m.attempts, [intercepted, fresh]);
  assert.match(intercepted, restoredPattern);
  assert.match(fresh, restoredPattern);
  assert.notEqual(fresh, intercepted);
  assert.equal(await m.live.get(intercepted).text(), "competitor");
  assert.equal(m.raw.get("draft:" + intercepted), "their draft");
  assert.equal(m.db.get("brollList:" + intercepted), "their shots");
  assert.ok(m.db.get("recent").some(r => r.name === intercepted && r.at === 777));
  assert.equal(await m.live.get(fresh).text(), "first");
  assert.deepEqual(restoredDrafts(m, fresh), ["draft", "words"]);
  assert.equal(m.db.get("brollList:" + fresh), "shots");
});

test("a writer that ignores Web Locks cannot enter between the empty check and write", async () => {
  const m = setup(), item = await m.remove();
  let blocked;
  m.hooks.beforeWrite = async n => {
    const target = await m.dir.getFileHandle(n);
    await assert.rejects(target.createWritable(), { name: "NoModificationAllowedError" });
    blocked = n;
  };
  const restored = await m.restart().restore(item.id);
  assert.match(blocked, restoredPattern);
  assert.equal(blocked, restored);
  assert.equal(await m.live.get(restored).text(), "first");
});

test("a failed probe cancellation still reports an unsupported browser", async t => {
  const m = setup();
  m.hooks.allowsTwo = true;
  const warn = t.mock.method(console, "warn", () => {});
  m.hooks.afterAbort = () => { throw Error("abort failed"); };
  await assert.rejects(m.remove(), { name: "NotSupportedError" });
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(await m.live.get(name).text(), "first");
});

for (const stage of ["write", "readback"]) {
  test(stage + " failure stays primary when abort also fails", async t => {
    const m = setup(), item = await m.remove();
    const warn = t.mock.method(console, "warn", () => {});
    const full = new DOMException("Full", "QuotaExceededError");
    if (stage === "write") m.hooks.beforeWrite = () => { throw full; };
    else m.hooks.badReadback = true;
    m.hooks.afterAbort = n => { if (restoredPattern.test(n)) throw Error("abort failed"); };
    await assert.rejects(m.restart().restore(item.id), stage === "write" ? error => error === full : /Restored file changed/);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /cancel/i);
    assert.equal(await m.trash.get(item.id).text(), "first");
    assert.equal((await m.restart().list())[0].id, item.id);
  });
}

for (const reason of ["ignoresMode", "allowsTwo", "badReadback", "writeQuota", "closeQuota", "historyQuota"]) {
  test(reason + " at restore keeps the full original available after restart", async () => {
    const m = setup(), item = await m.remove();
    m.hooks.now = time;
    await m.deleted.expire();
    m.hooks[reason] = true;
    await assert.rejects(m.restart().restore(item.id));
    m.hooks[reason] = false;
    m.hooks.now += 2 * RETENTION;
    await m.restart().expire();
    assert.equal((await m.restart().list())[0].id, item.id);
    assert.equal(await m.trash.get(item.id).text(), "first");
    const fresh = await m.restart().restore(item.id);
    assert.equal(await m.live.get(fresh).text(), "first");
    assert.deepEqual(restoredDrafts(m, fresh), ["draft", "words"]);
    assert.equal(m.db.get("brollList:" + fresh), "shots");
  });
}

test("a newer history row cannot be replaced during the restore transaction", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.beforeHistory = () => m.db.set("recent", [{ name: m.attempts[0], at: 777, browser: true }]);
  await assert.rejects(m.restart().restore(item.id));
  const [path] = m.attempts;
  assert.match(path, restoredPattern);
  assert.deepEqual(m.db.get("recent"), [{ name: path, at: 777, browser: true }]);
  assert.ok(!m.db.has("brollList:" + path));
  assert.equal((await m.restart().list())[0].id, item.id);
});

test("a draft from the original tab arriving during restore keeps its own slot", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.beforeHistory = () => m.raw.set("tabDraft:abc:" + m.attempts[0], "new draft");
  await assert.rejects(m.restart().restore(item.id));
  const [path] = m.attempts;
  assert.match(path, restoredPattern);
  assert.equal(m.raw.get("tabDraft:abc:" + path), "new draft");
  assert.deepEqual(restoredDrafts(m, path), ["draft", "words"]);
  assert.equal((await m.restart().list())[0].id, item.id);
});

test("restoring a legacy B-roll list uses the guarded database write", async () => {
  const m = setup();
  m.db.delete("brollList:" + name);
  m.raw.set("brollList:" + name, JSON.stringify("old shots"));
  const item = await m.remove();
  const restored = await m.restart().restore(item.id);
  assert.equal(m.db.get("brollList:" + restored), "old shots");
  assert.ok(!m.raw.has("brollList:" + restored));
});

test("the Unsaved changes page reads the drafts a real Delete puts away and a real Restore brings back", async () => {
  const m = setup(), kept = text => ({ text, at: 5, asks: [] });
  m.raw.clear();
  m.raw.set("draft:" + name, JSON.stringify(kept("Older")));
  m.raw.set("tabDraft:a123456789:" + name, JSON.stringify(kept("Newer")));
  const words = async () => {
    const { items, ...counts } = await fixture([...m.db], [...m.raw].map(([k, v]) => [k, JSON.parse(v)])).scan();
    assert.deepEqual(counts, { active: 0, invalid: 0, unsupported: 0 });
    const read = [];
    for (const i of items) read.push([i.name, i.kind, (await i.read()).text]);
    return read;
  };
  await m.remove();
  assert.equal(m.raw.size, 0);
  assert.deepEqual(await words(), [[name, "deleted", "Older"], [name, "deleted", "Newer"]]);
  await m.restart().restore((await m.restart().list())[0].id);
  assert.deepEqual(await words(), [[name, "uncertain", "Older"], [name, "uncertain", "Newer"]]);
});

for (const how of ["at once", "at the second try", "while its own drafts stayed", "after an earlier Delete and Restore"]) {
  test("after every single write of a Delete and a Restore that works " + how + ", each draft is on the Unsaved changes page once", async () => {
    const m = setup(), kept = text => JSON.stringify({ text, at: 5, asks: [] });
    m.raw.clear();
    m.raw.set("draft:" + name, kept("Older"));
    m.raw.set("tabDraft:a123456789:" + name, kept("Newer"));
    // A B-roll link to another file makes Delete keep what it cannot compare.
    if (how === "while its own drafts stayed") m.db.set("broll:" + name, { handle: { isSameEntry: async () => false } });
    const states = [];
    const note = () => states.push([[...m.db].filter(([k]) => /^(?:deletedScript|pendingRestore):/.test(k))
      .map(([k, v]) => [k, v?.name ? { ...v, link: null } : v]), [...m.raw]]);
    for (const map of [m.db, m.raw]) for (const write of ["set", "delete"]) {
      const real = map[write].bind(map);
      map[write] = (...args) => { const result = real(...args); note(); return result; };
    }
    note();
    if (how === "after an earlier Delete and Restore") {
      await m.remove();
      await m.restart().restore((await m.restart().list())[0].id);
    }
    await m.remove();
    const restore = async () => m.restart().restore((await m.restart().list())[0].id);
    if (how === "at the second try") {
      m.hooks.historyQuota = true;
      await assert.rejects(restore());
      m.hooks.historyQuota = false;
    }
    await restore();
    assert.ok(states.length > 8);
    for (const [records, slots] of states) {
      const { items } = await fixture(records, slots.map(([k, v]) => [k, JSON.parse(v)])).scan(), words = [];
      for (const i of items) words.push((await i.read()).text);
      assert.deepEqual(words.sort(), ["Newer", "Older"], JSON.stringify([records, slots.map(([k]) => k)]));
    }
  });
}

test("a damaged date never stops the list of Deleted scripts, which stays newest first", async () => {
  const m = setup(), dates = [1n, 100, 8.64e15 + 1, -8.64e15, Infinity, -1], ids = dates.map((_, i) => "b3210000-0000-4000-8000-00000000000" + i);
  for (const [i, id] of ids.entries()) {
    m.trash.set(id, file());
    m.db.set("deletedScript:" + id, { id, name: i + ".md", date: dates[i], local: [] });
  }
  assert.deepEqual((await m.deleted.list()).map(item => item.name), ["1.md", "5.md", "3.md", "0.md", "2.md", "4.md"]);
});

test("a held script stays in Deleted scripts and can be restored when its record is damaged", async () => {
  const id = "b3210000-0000-4000-8000-000000000001", raw = JSON.stringify({ text: "Kept", at: 1, asks: [] });
  for (const damage of [{ restoredAs: true }, { restoredAs: "beta.md" }, { restoring: false, restoredAs: "other-restored-" + "b321000000004000800000000000000a.md" },
    { id: undefined }, { name: undefined }, { name: 1 }]) {
    const m = setup();
    m.trash.set(id, file("held"));
    m.db.set("deletedScript:" + id, { id, name, date: 1, local: [["draft:", raw]], ...damage });
    const [item] = await m.deleted.list();
    assert.equal(item?.id, id, JSON.stringify(damage));
    assert.equal(typeof item.name, "string");
    const back = await m.deleted.restore(id);
    assert.equal(await m.live.get(back).text(), "held");
    assert.deepEqual(restoredDrafts(m, back), [raw]);
    assert.deepEqual(await m.deleted.list(), [], "gone from the list once it is back");
  }
});

test("a held script whose record names another id comes back on its own, and that record keeps its details", async () => {
  const id = "b3210000-0000-4000-8000-000000000001", raw = JSON.stringify({ text: "Of another script", at: 1, asks: [] });
  for (const other of ["b3210000-0000-4000-8000-000000000002", null, 1]) {
    const m = setup(), details = { id: other, name: "other.md", date: 1, history: { name: "other.md", browser: true, at: 5 },
      local: [["draft:", raw], ["brollList:", "[\"B1\"]"]], link: { name: "Shots" }, list: ["B1"] };
    m.trash.set(id, file("held"));
    m.db.set("deletedScript:" + id, structuredClone(details));
    assert.deepEqual(await m.deleted.list(), [{ id, name: "Recovered-" + id + ".md", date: null }]);
    m.hooks.historyQuota = true;
    await assert.rejects(m.deleted.restore(id));
    m.hooks.historyQuota = false;
    const back = await m.restart().restore(id);
    assert.match(back, /^Recovered-/);
    assert.equal(await m.live.get(back).text(), "held");
    assert.deepEqual(restoredDrafts(m, back), []);
    assert.equal(m.db.get("broll:" + back) ?? null, null);
    assert.equal(m.db.get("brollList:" + back) ?? null, null);
    assert.equal(m.db.get("recent").find(r => r.name === back).at === 5, false);
    assert.deepEqual(m.db.get("deletedScript:" + id), { ...details, restoring: false, restoredAs: back });
    assert.deepEqual(await m.restart().list(), [], "gone from the list once it is back");
    const { items } = await fixture([["deletedScript:" + id, m.db.get("deletedScript:" + id)]]).scan();
    assert.deepEqual(items.map(i => i.name), ["other.md"], "its draft can still be read");
  }
});

// Every field Restore reads from a record, in every shape it can have: what can be read comes back, once, at the first
// try, and the record keeps what was stored. Each case: the damaged fields, then what differs from a full restore.
const heldId = "b3210000-0000-4000-8000-000000000001", heldRaw = JSON.stringify({ text: "Kept", at: 1, asks: [] }), secondRaw = "second";
const fileHandle = { name: "shots.md", isSameEntry: async () => true }, bare = "Recovered-" + heldId + ".md";
const oldList = ["brollList:", JSON.stringify("old shots")], one = ["draft:", heldRaw], none = { drafts: [] };
const shapes = {
  "no damage": [{}],
  "id: missing": [{ id: undefined }],
  "name: missing": [{ name: undefined }, { as: bare }],
  "name: null": [{ name: null }, { as: bare }],
  "name: a number": [{ name: 1 }, { as: bare }],
  "name: an object": [{ name: {} }, { as: bare }],
  "name: empty": [{ name: " " }, { as: bare }],
  "name: with a slash": [{ name: "a/b\\c.md" }, { as: "a-b-c.md" }],
  "name: with half a character": [{ name: "a\ud800.md" }, { as: "a-.md" }],
  "name: only dots": [{ name: ".." }, { as: ".." }],
  "name: with an ending too long for a file": [{ name: "Notes." + "x".repeat(249) }, { as: "Notes." + "x".repeat(249) + ".md" }],
  "date: missing": [{ date: undefined }],
  "date: text": [{ date: "x" }],
  "date: outside what a date can hold": [{ date: 9e15 }],
  "history: missing": [{ history: undefined }, { at: 1 }],
  "history: null": [{ history: null }, { at: 1 }],
  "history: text": [{ history: "beta" }, { at: 1 }],
  "history: a list": [{ history: ["beta"] }, { at: 1 }],
  "history: a damaged time": [{ history: { name, browser: true, at: "x" } }, { at: 1 }],
  "history: a time and date that are both damaged": [{ date: "x", history: { name, browser: true, at: -1 } }, { at: time }],
  "drafts: missing": [{ local: undefined }, none],
  "drafts: null": [{ local: null }, none],
  "drafts: text": [{ local: "draft" }, none],
  "drafts: a number": [{ local: 1 }, none],
  "drafts: an object": [{ local: {} }, none],
  "drafts: an entry that is text": [{ local: [one, "x"] }],
  "drafts: an entry that is null": [{ local: [null, one] }],
  "drafts: an entry that is an object": [{ local: [{}, one] }],
  "drafts: an empty entry": [{ local: [[], one] }],
  "drafts: an entry without its words": [{ local: [["draft:"], one] }],
  "drafts: an entry whose words are no text": [{ local: [["draft:", 1], ["draft:", null], ["draft:", {}], one] }],
  "drafts: an entry whose key is no text": [{ local: [[null, heldRaw], ["draft:", secondRaw]] }, { drafts: [heldRaw, secondRaw] }],
  "drafts: a hole": [{ local: [, one] }],
  "drafts: one key twice": [{ local: [one, ["draft:", secondRaw]] }, { drafts: [heldRaw, secondRaw] }],
  "list: missing": [{ list: undefined }, { list: null }],
  "list: a number": [{ list: 1 }, { list: null }],
  "list: an object": [{ list: {} }, { list: null }],
  "list: missing, with an older one": [{ list: undefined, local: [oldList, one] }, { list: "old shots" }],
  "list: a number, with an older one": [{ list: 1, local: [oldList, one] }, { list: "old shots" }],
  "older list: not JSON": [{ list: undefined, local: [["brollList:", "{"], one] }, { list: null }],
  "older list: no text in it": [{ list: undefined, local: [["brollList:", "[1]"], one] }, { list: null }],
  "older list: its words are no text": [{ list: undefined, local: [["brollList:", 1], one] }, { list: null }],
  "older list: damaged beside a good one": [{ list: undefined, local: [["brollList:", "{"], oldList, one] }, { list: "old shots" }],
  "link: missing, with a list": [{ link: undefined }, { link: { name: "B-roll list" } }],
  "link: missing, without a list": [{ link: undefined, list: undefined }, { link: null, list: null }],
  "link: taken off": [{ link: null, list: null }, { link: null, list: null }],
  "link: text": [{ link: "x" }, { link: { name: "B-roll list" } }],
  "link: a number, without a list": [{ link: 1, list: null }, { link: null, list: null }],
  "link: empty": [{ link: {} }, { link: { name: "B-roll list" } }],
  "link: a name that is no text": [{ link: { name: 1 } }, { link: { name: "B-roll list" } }],
  "link: a handle that is no file": [{ link: { name: "Shots", handle: {} } }],
  "link: a file without its name": [{ link: { handle: fileHandle }, list: null }, { link: { name: "shots.md", handle: fileHandle }, list: null }],
  "link: its own words only": [{ link: { name: 1, text: "shots" }, list: null }, { link: { name: "B-roll list", text: "shots" }, list: null }],
  "link: taken off, damaged": [{ link: { name: "Shots", none: 1 } }],
  "a field called disputed": [{ disputed: { name: "other.md", local: [] } }],
  "a field called stored": [{ stored: { name: "other.md", local: [] } }],
};
for (const [what, [damage, differs = {}]] of Object.entries(shapes)) test("Restore brings back what can be read, " + what, async () => {
  const m = setup(), record = { id: heldId, name, date: 1, history: { name, browser: true, at: 123 }, local: [one], link: { name: "Shots" }, list: "shots", ...damage };
  const full = { as: name, at: 123, drafts: [heldRaw], link: { name: "Shots" }, list: "shots", ...differs };
  m.live.clear(); m.raw.clear(); m.db.clear(); m.db.set("recent", []);
  m.trash.set(heldId, file("held"));
  m.db.set("deletedScript:" + heldId, record);
  assert.deepEqual((await m.deleted.list()).map(item => item.name), [full.as]);
  const back = await m.deleted.restore(heldId);
  assert.deepEqual([...m.live.keys()], [back], "one copy");
  assert.equal(await m.live.get(back).text(), "held");
  assert.equal(JSON.parse(m.raw.get("restoredTitle:" + back) ?? "null") ?? back.replace(/-restored-[0-9a-f]{32}/, ""), full.as);
  assert.deepEqual(restoredDrafts(m, back), [...full.drafts].sort());
  assert.deepEqual(m.db.get("broll:" + back), full.link);
  assert.equal(m.db.get("brollList:" + back), full.list);
  assert.deepEqual(m.db.get("recent"), [{ name: back, browser: true, at: full.at }]);
  assert.deepEqual(m.db.get("deletedScript:" + heldId), { ...record, id: heldId, restoring: false, restoredAs: back }, "nothing in the record is lost");
  assert.deepEqual(await m.restart().list(), [], "gone from the list once it is back");
});

test("Restore brings back the words when the record is no record at all, and keeps what was there", async () => {
  for (const [record, kept] of [[undefined, { id: heldId, name: bare, date: null, local: [] }], [null, { id: heldId, name: bare, date: null, local: [] }],
    ["x", { stored: "x" }], [7, { stored: 7 }], [["draft:"], { stored: ["draft:"] }], [new Date(5), { stored: new Date(5) }], [new Map([[1, 2]]), { stored: new Map([[1, 2]]) }]]) {
    const m = setup();
    m.live.clear();
    m.trash.set(heldId, file("held"));
    m.db.set("deletedScript:" + heldId, record);
    const back = await m.deleted.restore(heldId);
    assert.match(back, /^Recovered-/);
    assert.equal(await m.live.get(back).text(), "held");
    assert.deepEqual(m.db.get("deletedScript:" + heldId), { ...kept, restoring: false, restoredAs: back });
    assert.deepEqual(await m.restart().list(), []);
    const { items, invalid } = await fixture([["deletedScript:" + heldId, m.db.get("deletedScript:" + heldId)]]).scan();
    assert.deepEqual([items.length, invalid > 0], [0, record != null], "a damaged record stays counted");
  }
});

test("damaged drafts of a restored script stay on the Unsaved changes page", async () => {
  const m = setup(), kept = [["draft:", heldRaw], ["?", JSON.stringify({ text: "Second", at: 1, asks: [] })], "x"];
  m.trash.set(heldId, file("held"));
  m.db.set("deletedScript:" + heldId, { id: heldId, name, date: 1, local: kept });
  await m.deleted.restore(heldId);
  const { items, invalid } = await fixture([["deletedScript:" + heldId, m.db.get("deletedScript:" + heldId)]]).scan(), words = [];
  for (const item of items) words.push((await item.read()).text);
  assert.deepEqual([words, invalid], [["Kept", "Second"], 1]);
});
