// Every save carries its own handle and text across script switches (TOOLS-308). Only the open script receives status changes.
// Conflict checks compare savedText fingerprints, never file times: another tab may write before the time is read.
// fileModified is display metadata (the draft's day and prompter link).
import * as SaveQueue from "./save-queue.js";
import { createDrafts, draftKey } from "./drafts.js";

// About 1.5 s after the last change to an open file or a new browser script. Ctrl/Cmd+S and page hide save at once.
export const AUTOSAVE_MS = 1500;

// The browser's own files, as app.js hands them to createSaving and to the B-roll part. Gives the file's time, to
// show; it proves nothing about whose words the file holds.
export async function writeHandle(handle, text) {
  const w = await handle.createWritable();
  try {
    await w.write(text);
    await w.close();
  } catch (error) {
    // A failed writer can still hold the empty file against recovery.
    try { await w.abort(); } catch { /* the browser may already have closed it */ }
    throw error;
  }
  try { return (await handle.getFile()).lastModified; } catch { return Date.now(); }
}
// A script's fingerprint: the SHA-256 of its words as a file gives them back (UTF-8, so half of a character pair
// counts as the "\ufffd" the file gets, and a byte-order mark in front counts as nothing: a file is read without it).
export async function fingerprint(text) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const sameWords = async (a, b) => a === b || (await fingerprint(a)) === (await fingerprint(b));
// Write access: a click may show the browser's prompt (`ask`); without it only access given before counts.
export async function permitted(handle, ask, mode = "readwrite") {
  const o = { mode };
  try {
    if (!handle.queryPermission) return true;
    if ((await handle.queryPermission(o)) === "granted") return true;
    return ask ? (await handle.requestPermission(o)) === "granted" : false;
  } catch { return false; }
}

// One tab's stand-in for navigator.locks.request (shared and exclusive holders in the order asked, ifAvailable), for a
// browser without Web Locks: it orders this tab's own work only. The tests share one between their tabs.
export function tabLocks() {
  const all = new Map(); // name -> { held: [mode], waiting: [{ mode, start }] }
  const free = (s, mode) => !s.held.length || (mode === "shared" && !s.held.includes("exclusive"));
  const next = (name) => {
    const s = all.get(name);
    while (s.waiting.length && free(s, s.waiting[0].mode)) { const w = s.waiting.shift(); s.held.push(w.mode); w.start(); }
    if (!s.held.length) all.delete(name);
  };
  return {
    request(name, options, fn) {
      if (typeof options === "function") { fn = options; options = {}; }
      const mode = options.mode ?? "exclusive";
      if (!all.has(name)) all.set(name, { held: [], waiting: [] });
      const s = all.get(name);
      if (options.ifAvailable && (s.waiting.length || !free(s, mode))) return Promise.resolve().then(() => fn(null));
      return new Promise((resolve, reject) => {
        const release = () => { s.held.splice(s.held.indexOf(mode), 1); next(name); };
        s.waiting.push({ mode, start: () => Promise.resolve().then(() => fn({ name, mode })).then((v) => { release(); resolve(v); }, (e) => { release(); reject(e); }) });
        next(name);
      });
    },
  };
}

// A timeout cancels the request. A late grant must never run the step.
export const LOCK_WAIT_MS = 10_000;

// For work that can run in one tab, keep going if Web Locks are unavailable.
export function alone(locks, name, fn, wait = LOCK_WAIT_MS, mode = "exclusive") {
  return runLocked(locks, name, fn, wait, { mode, optional: true });
}

// All tabs use the file name, even when one cannot look up the file's id.
// Keep the lock from the read through the end of the write.
export function withDiskLock(locks, handle, fn, wait = LOCK_WAIT_MS) {
  return runLocked(locks, `script-editor:write-file:${handle.name.toLowerCase()}`, fn, wait, { mode: "exclusive" });
}

function runLocked(locks, name, fn, wait, { mode, optional = false }) {
  return new Promise((resolve, reject) => {
    let step = "waiting";
    const asked = new AbortController();
    const late = setTimeout(() => {
      step = "late";
      reject(Object.assign(new Error("Another tab is still saving this. Try again."), { late: true }));
      asked.abort();
    }, wait);
    const run = async (lock) => {
      if (step !== "waiting") return;
      step = "running";
      clearTimeout(late);
      if (!optional && (lock?.name !== name || lock.mode !== mode)) {
        throw new Error("The browser couldn’t lock this file. Try saving again.");
      }
      return fn();
    };
    // A request can throw before returning a promise. Never retry a step that already started.
    const request = async () => locks.request(name, { mode, signal: asked.signal }, run);
    request().then(
      value => !optional && step === "waiting" ? run() : value,
      error => {
        if (step === "waiting") return run();
        throw error;
      },
    ).then(resolve, reject);
  });
}

// The scripts in the browser's folder, for all tabs of the browser. `dir()`: that folder. `store`: local storage.
// `locks`: navigator.locks (tabLocks without it). `write(handle, text)`: writes a file, gives its time.
//
// A browser copy left behind by a move to a file (another tab has it open, or the browser refused to delete it) is kept
// off the list by name (in `store`) and moved to Deleted scripts on a later listing; until then no script may take its name (app.js
// nameTaken). With the name goes the fingerprint of the copy's words as the tab that moved it knew them: only a copy
// that still holds exactly those words is the script that moved.
//
// Three kinds of lock keep the tabs from losing each other's words:
// - one for all cleanups, so one cleanup checks, deletes and frees a name before another (or another tab) looks at it;
// - one per script name, held shared by every tab that has that script open or kept aside (`open`) and by every save
//   into it (`saving`). A script is deleted only under that lock held alone, taken only when it is free at once: one in
//   use in a tab, or being saved into, is skipped, and a save that comes during a delete waits for it;
// - one per script name for writing, held alone by each save, from its look at the file to the end of its write: two
//   tabs' saves into one script run one after the other, so the second sees the first's words before it writes. A new
//   script (`create`) and a script taking another name (`rename`) write under that name's lock too.
export const LEFT_COPIES_KEY = "movedCopies"; // where the names of the copies left behind are kept (app.js browserHas reads it too)
export function createLeftCopies({ store, dir, hold, locks = tabLocks(), write = writeHandle, wait = LOCK_WAIT_MS }) {
  const KEY = LEFT_COPIES_KEY, PRINTS = "movedCopyPrints"; // the names, and each copy's fingerprint as the tab that moved it knew it
  const names = () => { const v = store.get(KEY); return Array.isArray(v) ? v : []; };
  const prints = () => { const v = store.get(PRINTS); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };
  const free = (gone) => {
    store.set(KEY, names().filter((n) => !gone.includes(n)));
    store.set(PRINTS, Object.fromEntries(Object.entries(prints()).filter(([n]) => !gone.includes(n))));
  };
  const lock = (fn) => locks.request("script-editor:moved-copies", fn);
  const key = (name) => `script-editor:script:${name}`;
  const writing = (name) => `script-editor:write:${name}`;
  // Runs fn while no tab has the script open or saves into it; where one does, nothing runs (null).
  const unused = (name, fn) => locks.request(key(name), { ifAvailable: true }, (held) => (held ? fn() : null));
  // Whether another tab has the script open or saves into it. This tab holds the name itself, so asking for the lock
  // alone would wait for its own: the locks held are looked at instead, and this tab's own are told by one it takes
  // here. A browser without Web Locks knows no other tab; where the locks can't be looked at, one may have it.
  async function elsewhere(name) {
    if (!locks.query) return false;
    const probe = `script-editor:who:${crypto.randomUUID()}`;
    try {
      return await locks.request(probe, async () => {
        const { held, pending } = await locks.query(), me = held.find((l) => l.name === probe).clientId;
        return [...held, ...pending].some((l) => l.name === key(name) && l.clientId !== me);
      });
    } catch { return true; }
  }
  const isGone = (e) => e?.name === "NotFoundError";
  // A script's row for the list (null: its file is gone). One whose time can't be read is listed without it.
  const row = async (handle) => {
    // Keep the File snapshot from this listing. Only Delete needs to read its contents.
    let file;
    try { file = await handle.getFile(); } catch (e) { if (isGone(e)) return null; }
    return { handle, name: handle.name, at: file?.lastModified ?? 0, browser: true, file };
  };

  // The browser scripts this tab has in use: the open one and those kept aside (a name, a list of names, or null for
  // none). A name is held until a later call leaves it out, or the tab closes. The promise ends once the names left
  // out are let go, so a cleanup that follows can take them.
  const mine = new Map(); // name -> { leave, left }
  function open(names) {
    const want = new Set([names].flat().filter((n) => n != null)), left = [];
    for (const [name, h] of [...mine]) if (!want.has(name)) { mine.delete(name); h.leave(); left.push(h.left); }
    for (const name of want) {
      if (mine.has(name)) continue;
      let leave;
      const until = new Promise((r) => { leave = r; });
      mine.set(name, { leave, left: locks.request(key(name), { mode: "shared" }, () => until).catch(() => {}) }); // no lock to be had: the script opens all the same, as before
    }
    return Promise.all(left).then(() => {});
  }
  // A save into the script `name` (fn: its look at the file, then its write) runs with the name held (asked for before
  // any wait, so a script that is left right after still has it) and alone among the saves into that script, in every
  // tab. Where the locks can't be asked for, the save runs all the same, once. A tab suspended halfway its own save or
  // delete is waited for as long as `alone` does, then this save ends as not saved.
  const saving = (name, fn) => alone(locks, key(name), () => alone(locks, writing(name), fn, wait), wait, "shared");
  // A new script, never over another one (getFileHandle with create would open it): the look and the write are one
  // save, so of two tabs that take the same free name at once one makes the script and the other is told.
  async function create(name, text, { blank = false, firstEdit = false } = {}) {
    let empty;
    try {
      return await saving(name, async () => {
        const d = await dir();
        let there = true;
        try { await d.getFileHandle(name); } catch (e) { if (!isGone(e)) throw e; there = false; }
        if (there) throw Object.assign(new Error(`${name} is in the browser already.`), { taken: true });
        const handle = await d.getFileHandle(name, { create: true });
        try {
          // A tab without Web Locks can take the name between lookup and creation.
          if (blank || firstEdit) {
            const file = await handle.getFile();
            if (file.size !== 0) throw fileChanged();
            if (blank) empty = { name, handle, file };
          }
          return { handle, modified: await write(handle, text) };
        } catch (cause) {
          throw Object.assign(new Error(cause?.message || "Could not save.", { cause }), { name: cause?.name || "Error", created: true });
        }
      });
    } catch (error) {
      // Only New script can retire its unwritten file. Release the save locks
      // first, then verify the original empty snapshot under Delete's locks.
      if (empty && error.created) {
        try {
          await unused(name, async () => {
            const chosen = await prepareRemoval(empty);
            await hold({ ...chosen, unwritten: true }, () => verifiedHandle(chosen), { automatic: true });
          });
        } catch { /* Leave uncertain files visible. Report the original save error. */ }
      }
      throw error;
    }
  }
  // A script takes another name (its title changed) only when no file has that name, looked up and moved under the
  // name's lock for writing. A name another tab is writing under right now is not waited for: false, as for a name
  // that is taken, and the script keeps its name until its next save. So does a script another tab has open: that tab
  // saves into the file by its old name.
  const rename = (handle, name) => locks.request(writing(name), { ifAvailable: true }, async (held) => {
    if (!held || (await elsewhere(handle.name))) return false;
    try { await (await dir()).getFileHandle(name); return false; } catch (e) { if (!isGone(e)) throw e; }
    await handle.move(name);
    return true;
  });
  // Handles can follow a replacement at the same path. Compare the listed file and its bytes on the
  // first click, then repeat the check under the exclusive lock immediately before removal.
  const fileChanged = () => Object.assign(new Error("The file changed"), { name: "FileChangedError" });
  async function verifiedHandle({ name, handle, modified, bytes }) {
    const d = await dir();
    const current = await d.getFileHandle(name);
    if (handle.name !== name || !(await handle.isSameEntry(current))) throw fileChanged();
    const file = await current.getFile();
    if (file.lastModified !== modified || file.size !== bytes.length) throw fileChanged();
    const now = new Uint8Array(await file.arrayBuffer());
    if (now.length !== bytes.length || !now.every((value, i) => value === bytes[i])) throw fileChanged();
    return current;
  }
  async function prepareRemoval({ name, handle, file }) {
    if (!file || file.name !== name) throw new Error("Cannot verify this file");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size) throw fileChanged();
    const chosen = { name, handle, modified: file.lastModified, bytes };
    await verifiedHandle(chosen);
    return chosen;
  }
  // False means another tab holds the file. A failed check or removal must never look like success.
  const remove = async (chosen) => (await unused(chosen.name, () =>
    hold(chosen, () => verifiedHandle(chosen)))) ?? false;

  // The caller holds the name alone. Check the original words, then let Delete check the
  // same snapshot again after it has saved the drafts and B-roll. Never remove by name.
  async function cleanup(name, known, original) {
    let handle, file;
    try {
      handle = await (await dir()).getFileHandle(name);
      if (typeof known !== "string" || (original && (original.name !== name || !(await original.isSameEntry(handle))))) return "changed";
      file = await handle.getFile();
      if (await fingerprint(await file.text()) !== known) return "changed";
    } catch (e) { return isGone(e) ? "gone" : "retry"; }
    try {
      const chosen = await prepareRemoval({ name, handle, file });
      return await hold(chosen, () => verifiedHandle(chosen), { automatic: true }) ? "held" : "failed";
    } catch (e) {
      // A busy writer can finish later. If recovery is unavailable, leave the script visible.
      return e.name === "NoModificationAllowedError" ? "retry" : "failed";
    }
  }
  const discard = async (name, words, handle) => {
    const result = await unused(name, async () => cleanup(name, await fingerprint(words), handle));
    return result === "held" || result === "gone";
  };

  // A copy in use or temporarily unreadable waits for the next listing. Keep only a
  // fingerprint of the words the exporting tab knew. Changed copies stay in the list.
  const afterMove = (name, words, handle) => lock(async () => {
    const known = await fingerprint(words);
    const result = await unused(name, () => cleanup(name, known, handle));
    if (result && result !== "retry") { if (names().includes(name)) free([name]); return; }
    // A busy name may already belong to a replacement. Never queue that file for later.
    if (handle && (handle.name !== name || !(await handle.isSameEntry(await (await dir()).getFileHandle(name))))) return;
    store.set(KEY, [...new Set([...names(), name])]);
    store.set(PRINTS, { ...prints(), [name]: known });
  });
  // Another listing may already have freed this name for a new script.
  const retry = (name) => lock(async () => {
    if (!names().includes(name)) return;
    await unused(name, async () => {
      if (await cleanup(name, prints()[name]) === "retry") return;
      free([name]);
    });
  });
  // The files among `skipped` (left out of a listing by their kept name) whose name is free now, as rows: a copy with
  // other words that a cleanup freed, in this listing or in another one at the same moment, or a new script that took
  // the name since. Read under the cleanups' lock, so a name is never looked at halfway through a cleanup.
  const shown = (skipped) => (skipped.length ? lock(async () => {
    const d = await dir(), rows = [];
    for (const name of skipped) {
      if (names().includes(name)) continue;
      let handle;
      try { handle = await d.getFileHandle(name); } catch { continue; }
      const r = await row(handle);
      if (r) rows.push(r);
    }
    return rows;
  }) : []);
  // After a full listing of the folder (`found`: every file name in it): the copies named in `left` (the names as the
  // listing started) that are still there go; the names whose copy went some other way (an older tab, cleared storage)
  // are freed. Gives the rows of the files the listing left out (`skipped`) that show after that.
  async function listed(left, found, skipped = left.filter((n) => found.has(n))) {
    const gone = left.filter((n) => !found.has(n));
    // Looked up again inside the lock: the name may have been kept again for a newer copy since the folder was read.
    if (gone.length) await lock(async () => {
      const d = await dir(), missing = [];
      for (const n of gone) {
        try { await d.getFileHandle(n); } catch (e) { if (isGone(e)) missing.push(n); }
      }
      if (missing.length) free(missing);
    });
    for (const n of left) if (found.has(n)) await retry(n);
    return shown(skipped);
  }
  // The scripts in the browser's folder, without the copies left behind; then those copies are cleaned, and every
  // file the walk left out whose name is free after that joins the list.
  async function list() {
    const out = [], left = names(), found = new Set(), skipped = [];
    try {
      for await (const handle of (await dir()).values()) {
        if (handle.kind !== "file") continue;
        found.add(handle.name);
        if (names().includes(handle.name)) { skipped.push(handle.name); continue; } // read live: another listing may have freed the name for a new script
        const r = await row(handle); // null: deleted meanwhile (a copy another cleanup took away)
        if (r) out.push(r);
      }
    } catch {
      return out; // the folder stopped listing: the scripts found so far show, and a partial walk frees no name
    }
    try { out.push(...(await listed(left, found, skipped))); } catch { /* the cleanup waits for the next listing; the scripts found still show */ }
    return out;
  }
  return { names, open, elsewhere, saving, create, rename, prepareRemoval, remove, discard, afterMove, listed, list };
}

// Makes a script in the browser under a free name: `make(name)`, and once more under `free()`, the name free by then, each
// time another tab (or another click) took the name between the look at it and the making (`taken`, copies.create).
export async function underFreeName(name, free, make) {
  for (;;) {
    try { return await make(name); } catch (e) {
      const next = e?.taken ? await free() : name;
      if (next === name) throw e;
      name = next;
    }
  }
}

/**
 * createSaving({ script, editor, files, browser, drafts, tab, gone, clock, on })
 * The caller keeps the open script's draft before it calls open() for another script.
 * - script: the open record; saving owns handle, name, inBrowser, blank, blankKey, downloaded, savedText, fileModified, saving,
 *   autoSaving, saveError, needsPermission, conflict and gone (its file is no longer there). No DOM; files and the clock are supplied below.
 * - editor: { ready(), doc(), text(), dirty(), paused() } — a script is open and the person may save it; its document
 *   object; its text as it would be saved; changed since the last save; a "/" command is being typed.
 * - files: { write(handle, text) → modified, file(handle) → { lastModified, text() }, permitted(handle, ask),
 *   pickSave(suggestedName) → handle (null where files can't be picked), download(text, name),
 *   held(name, fn) → fn's result: runs a save into a script in the browser with its name held, alone among the saves
 *   into that script in every tab (createLeftCopies saving; optional),
 *   heldFile(handle, fn) → fn's result: the same for a file on the computer, under a lock for that file; rejects when another
 *   tab keeps it too long (`alone`; optional) }
 * - browser: { name(from, doc) → a free name from the title, create(name, text, { firstEdit }) → { handle, modified },
 *   discard(name, text, handle) → takes one just made away again (optional) }
 * - drafts: local storage { get(key), set(key, value), del(key), keys(prefix) }; tab, gone: whose draft is whose
 *   (drafts.js createDrafts)
 * - keys: { of(handle, name) → the key a script's draft goes by (a file's own id, else its name), adopt(handle) → the
 *   key of a file just saved into (Save as; may be a promise) } (TOOLS-361; optional: without it drafts go by name)
 * - clock: { now(), later(fn, ms) → id, cancel(id) }
 * - on: { status(), conflict(at), gone() — the open script's file is not there any more, written(handle), done(moved),
 *   renamed(from, to, { clear, place }) → a promise: moves the script's keys, calls place() (which switches this record
 *   to the new file, and gives false when another script is open by then) in the same step, and gives what it gave;
 *   rejects when they could not move, with nothing changed,
 *   placed(handle, { was, words, browser }) — was: the browser copy the script moved out of, words: that copy as
 *   this tab last wrote or read it; left({ handle, text, modified }) — a script the person left was written (optional) }
 */
const BY_NAME = { of: (handle, name) => name, adopt: (handle) => handle.name };
export { draftKey };
export function createSaving({ script, editor, files, browser, drafts: store, tab, gone, keys = BY_NAME, clock, on }) {
  let queue = SaveQueue.emptyQueue();
  let timer = 0;
  // Once creation left a file behind, repeated flushes must not create more.
  // An explicit save can try again under a fresh name.
  let partial = false;
  let opened = 0; // counts open(): a Save as that lands after another script opened must leave that script alone

  // A save into a script in the browser runs with its name held from its first step to the end of its write, alone
  // among the saves into that script in every tab: the cleanup of a left-behind browser copy never deletes one that
  // words are on their way into, and no other tab's save lands between this save's look at the file and its write. A
  // save into a file on the computer runs alone among the tabs too; other programs know no such lock, and the
  // changed-on-disk check is the guard there.
  // The name is the file's own, read as the hold is asked for: a save that waited may be for a script that took
  // another name since (its title changed), and the other tabs know the file by the name it has now.
  // `fn` is told whether the file may be written. For a file on the computer that is asked first (`ask`): the browser's
  // question may stay open for long, and no other tab waits for its answer.
  const heldFile = (handle, fn) => (files.heldFile ? files.heldFile(handle, fn) : fn());
  async function held(browser, handle, ask, fn) {
    const step = async () => fn(await files.permitted(handle, ask));
    if (browser) return files.held ? files.held(handle.name, step) : step();
    if (!(await files.permitted(handle, ask))) return fn(false);
    return heldFile(handle, () => fn(true));
  }
  // The key a waiting request's draft goes by: its file's own (a file's id; a script in the browser by its name now);
  // the script's name for a request without a file.
  const keyOf = (req) => keys.of(req.handle, req.handle?.name ?? req.name);
  const drafts = createDrafts({ store, tab, gone });

  function stop() { clock.cancel(timer); timer = 0; }
  // Only New script sets blank. If recovery was unavailable, its first edit
  // creates the browser file. Never open a file picker from an auto-save.
  const canAutoSave = () => (script.handle || (browser && script.blank && !partial)) && !script.conflict && editor.dirty();
  function schedule() {
    stop();
    if (editor.paused()) return; // a "/" command is being typed: auto-save waits until the menu closes
    if (canAutoSave()) timer = clock.later(() => save({ auto: true }), AUTOSAVE_MS);
  }
  function flush() {
    stop();
    if (canAutoSave()) save({ auto: true });
  }

  const request = (force, auto) => ({
    handle: script.handle, name: script.name, text: editor.text(), browser: script.inBrowser,
    savedText: script.savedText, force, auto, extras: editor.extras?.(), since: drafts.step(), draft: editor.draft?.(),
  });
  // A script the person left could not be written: its words are kept under its own key, so reopening it offers
  // "Unsaved changes from …" (drafts.js failed). `since`: when the save was asked for, a step of the drafts.
  function keepDraft(req, text) {
    const k = keyOf(req), open = !!script.handle && req.handle !== script.handle && k === keys.of(script.handle, script.name);
    drafts.failed(k, req.handle, { text, at: clock.now(), since: req.since, open, draft: req.draft });
  }
  // The person discarded these words after this save was asked for: they go to no file any more.
  const discarded = (req, text) => drafts.discarded(keyOf(req), text, req.since);
  // The changed-on-disk check: the file holds other words than this tab last wrote into it or read from it
  // (`savedText`). Gives { at: the file's time, to show }, else null. The file's time decides nothing.
  async function diskConflict(handle, req) {
    if (req.force) return null;
    const f = await files.file(handle);
    if (f.unchanged) return null; // a new Studio script whose file was never there (studio-helper.js `absent`)
    return (await sameWords(await f.text(), req.savedText)) ? null : { at: f.lastModified };
  }
  // Write a left script's snapshot straight to its own file, with auto-save rules: no permission prompt, and the
  // changed-on-disk check. `script` is never touched.
  async function writeLeft(snap) {
    let lost = false;
    try {
      const written = await held(snap.browser, snap.handle, false, async (may) => {
        if (!may || (await diskConflict(snap.handle, snap)) || discarded(snap, snap.text)) return null;
        return { handle: snap.handle, text: snap.text, modified: await files.write(snap.handle, snap.text, snap.extras) };
      });
      if (written) return written;
    } catch (e) { if (e?.name === "NotFoundError") lost = true; /* kept as a draft below */ }
    keepDraft(snap, snap.text);
    if (lost) on.leftGone?.(snap.handle); // renamed or deleted elsewhere: a draft under its old name shows in no list
    return null;
  }
  // No save runs: everything asked for so far has been written or kept as a draft (TOOLS-358: a delete waits for it).
  let idleWaits = [], directLeft = 0; // directLeft: saveLeft writes running outside the queue
  const settleIdle = () => {
    if (script.saving || directLeft) return;
    const w = idleWaits;
    idleWaits = [];
    for (const done of w) done();
  };
  const idle = () => (script.saving || directLeft ? new Promise((done) => idleWaits.push(done)) : Promise.resolve());
  // A left script's words reached its file: the app keeps what that file now holds (`left` is optional).
  const wroteLeft = (written) => {
    if (written) { drafts.wrote(keyOf(written), written.text); on.left?.(written); }
    return written;
  };

  // The open script could not be written.
  function failed(e, handle) {
    // The Studio helper refuses a save when the file changed after the check above.
    if (e?.status === 409) { script.conflict = true; on.conflict(clock.now()); return; }
    script.saveError = e?.message || "Could not save.";
    if (e?.name !== "NotFoundError") return;
    // The file was renamed or deleted elsewhere. It is never made again by itself: its words stay here, and the person
    // is offered a copy of them, once.
    script.saveError = `${handle.name} is gone: it was renamed or deleted elsewhere.`;
    if (script.gone) return;
    script.gone = true;
    on.gone?.();
  }

  async function save({ force = false, auto = false } = {}) {
    if (!editor.ready()) return;
    if (script.saving) {
      // Auto-save without a file does nothing; a click without a file waits for its turn to pick one.
      if (script.handle || !auto) queue = SaveQueue.queueSave(queue, request(force, auto));
      return;
    }
    if (!script.handle && auto && !canAutoSave()) return;
    if (!script.handle) return browser ? saveInBrowser(auto) : saveAs();
    stop();
    const { handle, savedText, inBrowser } = script;
    const text = editor.text();
    const extras = editor.extras?.(); // taken with the text: another script may be open by the time it is written
    const since = drafts.step(), draft = editor.draft?.(); // its open asks and flags, for when it can't be written
    let written = null;
    script.saving = true;
    script.autoSaving = auto;
    script.saveError = "";
    on.status();
    try {
      // A click or key press may show the browser's permission prompt; auto-save may not, so it shows "Allow saving to …".
      await held(inBrowser, handle, !auto, async (may) => {
        if (!may) {
          if (!auto) throw new Error("No permission to write this file.");
          if (handle === script.handle) script.needsPermission = true;
          return;
        }
        if (handle === script.handle) script.needsPermission = false;
        const conflict = await diskConflict(handle, { force, savedText });
        if (conflict && handle === script.handle) {
          script.gone = false;
          script.conflict = true;
          on.conflict(conflict.at);
        } else if (!conflict && !discarded({ handle, since }, text)) {
          // Written to the file it was made for, even if another script was opened meanwhile.
          written = { handle, text, modified: await files.write(handle, text, extras) };
          if (handle === script.handle) {
            script.fileModified = written.modified;
            script.conflict = script.gone = false;
            script.savedText = text;
            // A rename that fails leaves the old name; the text is saved either way.
            try { await on.written(handle); } catch { /* keeps its name */ }
          }
        }
      });
    } catch (e) {
      // A script the person already left keeps its local draft; its problem must not show on the new one.
      if (handle === script.handle) failed(e, handle);
    }
    if (!written && handle !== script.handle) keepDraft({ handle, since, draft }, text);
    if (written && handle !== script.handle) wroteLeft(written);
    queue = SaveQueue.settleQueue(queue, written);
    return drain(false);
  }
  // Scripts the person left go straight to their own files; requests that arrive meanwhile keep waiting. Then the
  // open script's own waiting request runs.
  async function drain(moved) {
    for (;;) {
      const { left, current } = SaveQueue.splitQueue(queue, script.handle);
      if (!left.length) { queue = SaveQueue.emptyQueue(); script.saving = false; finish(current, moved); settleIdle(); return; } // after a waiting save starts
      queue = { waiting: current, left: [] };
      for (const snap of left) {
        const written = wroteLeft(await writeLeft(snap));
        queue = SaveQueue.settleQueue(queue, written);
        for (const done of snap.waits || []) done(written); // only the saveLeft calls whose words this was
      }
    }
  }
  // A script the person left changed while it waited (their agent's answer landed in it, TOOLS-358): its words go to
  // its own file with the auto-save rules. While a save runs, they wait in the queue like any script left behind, after
  // an older write of the same file, and are compared with what that write left. Gives { handle, text, modified }, or
  // null when the words were kept as a draft instead; `draft`: its asks and flags then go along. `script` is never touched.
  function saveLeft(left) {
    const snap = { ...left, since: drafts.step() };
    if (!script.saving) {
      directLeft++;
      return writeLeft(snap).then(wroteLeft).finally(() => { directLeft--; settleIdle(); });
    }
    return new Promise((done) => { queue = SaveQueue.queueLeft(queue, { ...snap, force: false, auto: true, waits: [done] }); });
  }
  function finish(current, moved) {
    script.autoSaving = false;
    on.done(moved);
    // The open script's own waiting request runs with its own flags.
    if (current) save({ force: current.force, auto: current.auto });
    else if (!script.saveError && !script.needsPermission) schedule();
  }
  // After "The file changed on disk": the person keeps this version.
  function saveMine() {
    script.conflict = false;
    return save({ force: true });
  }
  async function allow() {
    if (!script.handle) return;
    if (await files.permitted(script.handle, true)) { script.needsPermission = false; on.status(); save(); }
    else { script.needsPermission = false; script.saveError = "No permission to write this file."; on.status(); }
  }

  // The end of a save that gave the script another place (Save as, or into the browser). `mine`: `opened` as it began.
  function afterDirect(mine) {
    // With another script open now, the saves made meanwhile run as after any save: scripts left go to their own
    // files (or drafts), then the open script's own request with its own flags (a click may still show the prompt).
    if (mine !== opened) return drain(true);
    // Requests made during a save-as belonged to the old place; the new file is now current. Words for scripts left
    // behind (an agent's answer in a script kept aside, saveLeft) still go to their own files first.
    if (queue.left.length) { queue = { waiting: null, left: queue.left }; return drain(true); }
    script.saving = false;
    script.autoSaving = false;
    settleIdle();
    queue = SaveQueue.emptyQueue();
    on.done(true);
    if (script.handle || !script.saveError) schedule();
  }

  // Keep the latest asks, flags and any newer words under the new file's key
  // before letting go of the private one. A full store must leave both the
  // draft and the B-roll list with the open script so a retry can take them.
  function transferBlank(to, handle, written) {
    const draft = editor.draft?.();
    if (draft) {
      const remaining = { ...draft, text: draft.text === written ? null : draft.text };
      if ((remaining.text != null || remaining.asks?.length || remaining.broll) &&
          !drafts.keep(to, remaining, handle, { requireDetails: true })) {
        throw Error("This browser can't keep the unsaved changes here.");
      }
    }
    drafts.del(script.blankKey);
  }

  // "Markdown file (.md)" and Ctrl/Cmd+S without an open file where nothing can be saved in the browser: pick where to
  // save, then keep auto-saving there.
  async function saveAs() {
    if (!editor.ready() || script.saving) return;
    const text = editor.text(), mine = opened;
    const was = script.inBrowser ? script.handle : null;
    // This script's own key, as it is before any wait: if the person leaves it meanwhile, the app keeps its draft
    // under that key.
    const own = script.blankKey || keys.of(script.handle, script.name);
    // Where files can't be saved, a script in the browser stays there and a copy downloads.
    if (was && !files.pickSave) return files.download(text, script.name);
    script.saveError = "";
    try {
      if (files.pickSave) {
        let handle;
        try { handle = await files.pickSave(script.name); }
        catch (e) { if (e?.name === "AbortError") return; throw e; }
        script.saving = true;
        on.status();
        // Never between another tab's look at that file and its write.
        const modified = await heldFile(handle, () => files.write(handle, text));
        const to = await keys.adopt(handle); // the file's own key, once it is kept (TOOLS-361)
        const words = script.savedText; // the browser copy as this tab last wrote or read it
        // The file's own key (also for a file of the same name in another folder) takes this script's B-roll link and
        // list in one step with the script (app.js moveKeys). A script leaving the browser frees its name there, so its
        // old keys are cleared; a file on disk or the demo keeps its own. When the list can't go along, that is an
        // error: the script stays where it was, and the file holds a copy of its words.
        const from = mine === opened ? script.blankKey || keys.of(script.handle, script.name) : to;
        const place = () => {
          if (mine !== opened) return false;
          if (to !== from) {
            // A file picked again keeps its key (TOOLS-361): the draft kept for what it held before goes, so none of
            // that script's asks or words come back. Its own key only, never a name another script may go by.
            if (to !== handle.name) drafts.drop(to);
            if (script.blankKey) transferBlank(to, handle, text);
            else {
              drafts.del(from);
              drafts.move(from, to, { clear: !!was });
            }
          }
          Object.assign(script, { name: handle.name, fileModified: modified, handle, inBrowser: false, blank: "", blankKey: "", downloaded: false, needsPermission: false, conflict: false, gone: false, savedText: text });
          return true;
        };
        if (to === from ? place() : await on.renamed(from, to, { clear: !!was || !!script.blankKey, place })) {
          // The script moved to its file: the copy in the browser goes.
          on.placed(handle, was ? { was, words } : { was });
        } else {
          // Another script opened while it was written: the file holds this text and is listed; the script open now
          // keeps its own file, name, draft and B-roll keys, and the browser copy stays. The draft kept for what the
          // picked file held before goes, unless that file is the script open now, or this script's own file (Save as
          // onto itself): the draft under its key is the one kept as the person left it, with its asks, marks and
          // "Check" flags, for the words just written.
          if (to !== handle.name && to !== own && to !== keys.of(script.handle, script.name)) drafts.drop(to);
          on.placed(handle, {});
        }
      } else {
        files.download(text, script.name);
        if (script.blankKey) script.downloaded = true;
        script.fileModified = clock.now(); // the downloaded copy is from now; the old file's day no longer fits it
        script.savedText = text;
      }
    } catch (e) {
      if (mine === opened) script.saveError = e?.message || "Could not save.";
    }
    return afterDirect(mine);
  }
  // The open script's file is gone and the person wants its words kept: in the browser under a free name when it was
  // there (a later save may give it its title's name, as for any script), else in a file they pick.
  async function saveCopy() {
    const mine = opened;
    while (script.saving) await idle();
    if (mine === opened && script.gone) return script.inBrowser && browser ? saveInBrowser() : saveAs();
  }
  // A first edit or Ctrl/Cmd+S on a script without a file saves it in the browser.
  async function saveInBrowser(auto = false) {
    if (!editor.ready() || script.saving) return;
    const doc = editor.doc(), text = editor.text(), from = script.name, mine = opened;
    const firstEdit = !!script.blank, blankKey = script.blankKey;
    // Undo replaces the document while a first save is running. Only opening
    // another script ends this blank's claim on the file we just created.
    const current = () => mine === opened && (firstEdit || editor.doc() === doc);
    script.saving = true;
    script.autoSaving = auto;
    script.saveError = "";
    on.status();
    try {
      const { handle, modified } = await underFreeName(await browser.name(from, doc), () => browser.name(from, doc), (name) => browser.create(name, text, { firstEdit }));
      const place = () => {
        if (!current()) return false;
        if (blankKey) transferBlank(handle.name, handle, text);
        else if (from !== handle.name) drafts.move(from, handle.name);
        Object.assign(script, { name: handle.name, handle, inBrowser: true, blank: "", blankKey: "", downloaded: false, fileModified: modified, savedText: text, needsPermission: false, conflict: false, gone: false });
        return true;
      };
      // Its B-roll list goes along in one step (app.js moveKeys), or the copy just made goes again.
      if (current()) {
        try { await on.renamed(blankKey || from, handle.name, { clear: !!blankKey, place }); }
        catch (e) {
          if (blankKey && mine === opened) partial = true;
          await browser.discard?.(handle.name, text, handle);
          throw e;
        }
      }
      on.placed(handle, { browser: true });
    } catch (e) {
      if (current()) {
        if (e?.created) partial = true;
        script.saveError = e?.message || "Could not save.";
      }
    }
    return afterDirect(mine);
  }

  // Another script opens: its record starts from its file (a pending auto-save of the last one was flushed before).
  function open({ handle = null, name, browser: inBrowser = false, blankKey = "", savedText, modified = 0 }) {
    opened++;
    partial = false;
    // A waiting click without a file (the demo's Ctrl+S during its Save as) has nowhere to go once its script is left,
    // and never runs on the script opened now. Its words are in the draft the app keeps on leaving (loadText), which is
    // as new or newer, or the app found nothing unsaved.
    if (queue.waiting && !queue.waiting.handle) queue = { ...queue, waiting: null };
    Object.assign(script, {
      name, handle, inBrowser: !!handle && inBrowser, blank: "", blankKey, downloaded: false, savedText,
      fileModified: modified, saveError: "", needsPermission: false, conflict: false, gone: false,
    });
    stop();
  }
  // The handles saves are waiting for: a file the switcher hands over again is the same file.
  const queued = () => [queue.waiting?.handle, ...queue.left.map((x) => x.handle)].filter(Boolean);

  return { save, schedule, flush, stop, saveAs, saveCopy, saveMine, saveLeft, idle, allow, open, queued, drafts };
}
