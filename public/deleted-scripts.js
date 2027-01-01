// The holding directory is a sibling of scripts, never part of its inventory or export.
// Save the record before the move. Keep the backup after a verified restore until normal expiry.
import { restoredFrom, restoredKey, restoredName } from "./restored-key.js";
export const RETENTION = 30 * 24 * 60 * 60 * 1000;
const record = id => "deletedScript:" + id;
const pending = name => "pendingRestore:" + name;
const link = name => "broll:" + name;
const listKey = name => "brollList:" + name;
const validId = id => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);

const object = value => Object.prototype.toString.call(value) === "[object Object]";
const named = value => typeof value === "string" && value.trim() !== "";
const moment = value => Number.isFinite(value) && value > 0 && value <= 8.64e15; // the last time a date can hold

// A name the browser takes for a file. A whole one stays as it is.
function fileName(name) {
  const safe = name.replace(/[/\\\p{Cs}]/gu, "-");
  try { restoredName(safe, "0".repeat(32)); return safe; } catch { return safe + ".md"; } // its ending alone fills the name
}

// The B-roll link the editor can open again. A whole one stays as it is. A damaged one gives its file or its words, or a
// name for the list kept beside it. A link taken off on purpose is a stored null and stays off.
function readableLink(link, list) {
  if (link === null) return null;
  const { name, handle, text, none } = object(link) ? link : {}, file = typeof handle?.isSameEntry === "function";
  if (none === true || (named(name) && (file || handle == null) && none === undefined && (text === undefined || typeof text === "string"))) return link;
  const label = [name, handle?.name, "B-roll list"].find(named);
  if (file) return { name: label, handle };
  return typeof text === "string" ? { name: label, text } : list !== null ? { name: label } : null;
}

// Never reserve the old path, even when it looks free. A competing empty file there
// would be indistinguishable from our own reservation. Use fresh randomness on every try.
const freshName = original => restoredName(original, crypto.randomUUID().replaceAll("-", ""));

// Never expire on the device clock alone. A stale response, an offline tab or a large clock
// discrepancy postpones cleanup. No script information leaves the browser.
export async function trustedTime(request = fetch, localTime = Date.now()) {
  try {
    const reply = await request("/?date=" + crypto.randomUUID(), {
      method: "HEAD", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    const date = Date.parse(reply.headers.get("Date"));
    const age = reply.headers.get("Age");
    if (reply.ok && (age === null || age === "0") && Math.abs(date - localTime) < 120000) return date;
  } catch { /* try again next visit */ }
  return null;
}

async function exists(folder, name) {
  try { await folder.getFileHandle(name); return true; }
  catch (e) { if (e.name === "NotFoundError") return false; throw e; }
}

// Cleanup must not replace the error that stopped recovery or undo a verified result.
async function cancelWriter(writer) {
  try { await writer.abort(); }
  catch { console.warn("Couldn’t cancel a browser file writer during script recovery."); }
}

// A Web Lock only coordinates editor tabs. Require a browser writer lock too. Older browsers
// may silently ignore the mode option, so prove that a normal writer cannot open alongside it.
async function exclusiveWriter(handle) {
  if (!handle.createWritable) throw new DOMException("File writes unavailable", "NotSupportedError");
  let recognized = false;
  const writer = await handle.createWritable({
    get mode() { recognized = true; return "exclusive"; },
    keepExistingData: true,
  });
  try {
    if (recognized) {
      let probe;
      try { probe = await handle.createWritable(); }
      catch (error) {
        if (error.name === "NoModificationAllowedError") return writer;
        throw error;
      }
      await cancelWriter(probe);
    }
    throw new DOMException("Exclusive file writes unavailable", "NotSupportedError");
  } catch (error) {
    await cancelWriter(writer);
    throw error;
  }
}

async function contents(handle) {
  const file = await handle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size) throw new Error("Incomplete file");
  return bytes;
}

export function createDeletedScripts({ dir, holding, local, idb, locks, taken, now = Date.now, clock, precision = 0 }) {
  // Lock failure is a refusal. Running unlocked would let another tab take the same name.
  const exclusive = (key, fn) => locks.request("script-editor:" + key, { ifAvailable: true }, lock => {
    if (!lock) throw new Error("In use elsewhere");
    return fn();
  });
  const forItem = (id, fn) => {
    if (!validId(id)) throw new Error("Invalid recovery id");
    return exclusive("deleted:" + id, fn);
  };
  const forName = (name, fn) => exclusive("write:" + name, () => exclusive("broll:" + name, fn));

  // Also keep each tab's draft and the list format from before IndexedDB. Store raw values
  // so a refusal or a change between reads never turns into a request to discard a draft.
  function localCopies(name) {
    const keys = local.keys().filter(key => key === "draft:" + name || key === listKey(name) ||
      (key.startsWith("tabDraft:") && key.slice(key.indexOf(":", 9) + 1) === name));
    return keys.map(key => [key.slice(0, -name.length), local.read(key)]).filter(([, value]) => value !== null);
  }

  // Test a move between folders, as Delete does. Keep both ends outside
  // scripts. Reuse a single temporary name even after a failed cleanup.
  async function checkBlank() {
    if (!locks?.request) throw new DOMException("Web Locks unavailable", "NotSupportedError");
    await exclusive("blank-check", async () => {
      const folder = await holding(true);
      const checks = await folder.getDirectoryHandle("blank-check", { create: true });
      const probe = await checks.getFileHandle("probe", { create: true });
      if ((await probe.getFile()).size !== 0) throw new Error("Blank check file changed");
      if (!probe.move) throw new DOMException("File moves unavailable", "NotSupportedError");
      const writer = await exclusiveWriter(probe);
      try {
        await writer.write("");
        await writer.close();
      } catch (error) {
        await cancelWriter(writer);
        throw error;
      }
      const to = "blank-check-result";
      const clearProbe = async () => {
        const file = await (await folder.getFileHandle(to)).getFile();
        if (file.size !== 0) throw new Error("Blank check file changed");
        await folder.removeEntry(to); // Only this check's empty temporary file, never a recovery id.
      };
      if (await exists(folder, to)) await clearProbe();
      await probe.move(folder, to);
      await clearProbe();
      // A file can be writable even when its recovery record would fail.
      local.keys();
      const previous = await idb.read("blank-check");
      if (previous != null && previous !== true) throw new Error("Blank check record changed");
      await idb.put("blank-check", true);
      await idb.erase("blank-check");
    });
  }

  // Called inside the script's exclusive lock. A crash before move leaves the original in place.
  // After move the bytes at the instant of the move are recoverable, even for an outside writer.
  async function hold(chosen, verify) {
    if (!locks?.request) throw new DOMException("Web Locks unavailable", "NotSupportedError");
    const { name, shared } = chosen, id = crypto.randomUUID();
    return forItem(id, () => forName(name, async () => {
      // Do not put a script out of reach on a browser that cannot safely restore it.
      const original = await (await dir()).getFileHandle(name);
      if (!original.move) throw new DOMException("File moves unavailable", "NotSupportedError");
      await (await exclusiveWriter(original)).abort();
      const folder = await holding(true);
      if (await exists(folder, id) || await idb.read(record(id))) throw new Error("Recovery id in use");
      const history = (await idb.read("recent"))?.find(r => r.browser && r.name === name);
      const item = {
        id, name: chosen.title ?? name, date: now(), history, local: localCopies(name),
        link: await idb.read(link(name)), list: await idb.read(listKey(name)),
      };
      if (chosen.unwritten && (shared || history || item.local.length || item.link != null || item.list != null)) {
        throw new Error("The new file is in use");
      }
      const summary = { id, name: item.name, date: item.date };
      await idb.put(record(id), item);
      try {
        // A draft can arrive while the recovery record is being written.
        if (chosen.unwritten && await reserved(name)) throw new Error("The new file is in use");
        const handle = await verify();
        if (chosen.unwritten && localCopies(name).length) throw new Error("The new file is in use");
        await handle.move(folder, id);
      } catch (error) {
        // A move may have completed even if the caller did not see its result.
        if (await exists(folder, id)) return summary;
        await idb.erase(record(id));
        throw error;
      }
      try {
        if (!(await exists(await dir(), name))) {
          // A file handle has no JSON identity. Compare it while holding the B-roll lock.
          const current = await idb.read(link(name));
          if (item.link?.handle || current?.handle) {
            if (!item.link?.handle || !current?.handle || !(await item.link.handle.isSameEntry(current.handle))) return summary;
          }
          const pairs = shared ? [] : [[link(name), null, item.link], [listKey(name), null, item.list]];
          await idb.editRecent(rows => rows.filter(r => !(history && r.browser && r.name === name && r.at === history.at)), pairs);
          if (!shared && !(await exists(await dir(), name))) {
            for (const [prefix, raw] of item.local) if (local.read(prefix + name) === raw) local.remove(prefix + name);
            if (local.read("restoredTitle:" + name) === JSON.stringify(item.name)) local.remove("restoredTitle:" + name);
          }
        }
      } catch { /* keep both copies on uncertainty, as after a restart */ }
      return summary;
    }));
  }

  // What can be read of a record. The file is held under this id, so its words come back whatever the record looks like.
  // An unknown date cannot start expiry. A failed read propagates so a retry can recover the details. A record that
  // names another id can be another script's: it gives nothing. `stored` is what the record goes on holding, as it was,
  // so nothing left out here is lost and the Unsaved changes page can still show it.
  async function details(id) {
    const found = await idb.read(record(id));
    const lost = { id, name: "Recovered-" + id + ".md", date: null, local: [] };
    const stored = object(found) ? { ...found, id: found.id === undefined ? id : found.id } : found == null ? lost : { stored: found };
    const item = stored.id === id ? stored : lost;
    const name = named(item.name) ? fileName(item.name) : lost.name;
    // Only a name Restore gives says that the script is back.
    const restoredAs = stored.restoring === false && restoredFrom(stored.restoredAs, name) ? stored.restoredAs : undefined;
    const local = (Array.isArray(item.local) ? item.local : []).filter(pair => Array.isArray(pair) && typeof pair[1] === "string");
    const old = local.filter(([prefix]) => prefix === "brollList:").map(([, raw]) => { try { return JSON.parse(raw); } catch { return null; } });
    const list = [item.list, ...old].find(text => typeof text === "string") ?? null;
    return {
      id, name, date: item.date, restoredAs, stored, list, link: readableLink(item.link, list),
      drafts: local.filter(([prefix]) => prefix !== "brollList:").map(([, raw]) => raw),
      history: object(item.history) ? item.history : {},
    };
  }

  async function* heldIds() {
    const folder = await holding(false);
    if (folder) for await (const file of folder.values()) {
      if (file.kind === "file" && validId(file.name)) yield file.name;
    }
  }

  async function list(firstOnly = false) {
    const items = [];
    for await (const id of heldIds()) {
      const item = await details(id);
      if (!item.restoredAs) items.push({ id, name: item.name, date: item.date });
      if (firstOnly && items.length) break;
    }
    // Damaged or unknown: last, below every date. A date lies within 8.64e15 ms of 1970.
    const time = item => typeof item.date === "number" && Math.abs(item.date) <= 8.64e15 ? item.date : -9e15;
    return items.sort((a, b) => time(b) - time(a));
  }
  const hasDeleted = async () => (await list(true)).length > 0;

  async function reserved(name) {
    return localCopies(name).length > 0 || local.read("restoredTitle:" + name) !== null || await idb.read(link(name)) != null ||
      await idb.read(listKey(name)) != null || (await idb.read("recent"))?.some(r => r.browser && r.name === name);
  }

  // A fresh name alone is not proof of a failed restore. Another tab's draft
  // or B-roll takes precedence over the pending record.
  async function unfinished(name) {
    const id = await idb.read(pending(name));
    if (!validId(id)) return false;
    const prefix = "tabDraft:restore" + id.replaceAll("-", "") + "-";
    if (localCopies(name).some(([key]) => !key.startsWith(prefix))) return false;
    return await idb.read(link(name)) == null && await idb.read(listKey(name)) == null;
  }

  async function restoreDetails(item, name) {
    if (await reserved(name)) throw new Error("Script details changed");
    // Keep the full label across reloads when the private path could only fit a short stem.
    const shortened = name.replace(/-restored-[a-f0-9]{32}(?=\.[^.]+$)/i, "") !== item.name;
    if (shortened) local.write("restoredTitle:" + name, JSON.stringify(item.name));
    // The original tab can still write its own draft key. Give each restored draft a
    // separate slot that the editor already reads as a copy from a closed tab.
    const restored = new Map();
    for (const raw of item.drafts) {
      const key = restoredKey(item.id, restored.size, name);
      if (local.read(key) !== null) throw new Error("Draft changed");
      local.write(key, raw);
      restored.set(key, raw);
    }
    // Leave partial copies alone on failure. A retry skips those names.
    const draftsSafe = () => {
      if (shortened && local.read("restoredTitle:" + name) !== JSON.stringify(item.name)) return false;
      const current = localCopies(name);
      return current.length === restored.size && current.every(([prefix, raw]) => restored.get(prefix + name) === raw);
    };
    await idb.editRecent(rows => {
      if (!draftsSafe()) throw new Error("Draft changed");
      if (rows.some(r => r.browser && r.name === name)) throw new Error("History changed");
      const row = { ...item.history, name, browser: true, at: [item.history.at, item.date].find(moment) ?? now() };
      return [row, ...rows];
    }, [[link(name), item.link, null], [listKey(name), item.list, null], [pending(name), null, item.id]]);
    if (!draftsSafe()) throw new Error("Draft changed");
  }

  async function copyToFreeName(dest, name, bytes, item) {
    if (await exists(dest, name) || await reserved(name)) return false;
    // Record the attempt before creating an empty file. Clear it in the transaction
    // that publishes history, so even a restored blank stays visible after eviction.
    await idb.put(pending(name), item.id);
    // create:true can return a file that another tab just made. Never write until the
    // browser excludes other writers and we can see that the destination is empty.
    let target;
    try {
      if (!(await exists(dest, name))) target = await dest.getFileHandle(name, { create: true });
    } finally {
      // We never acquired this path. A later blank there belongs to someone else.
      if (!target) await idb.erase(pending(name)).catch(() => console.warn("Couldn’t clear an unused restore reservation."));
    }
    if (!target) return false;
    let writer;
    try { writer = await exclusiveWriter(target); }
    catch (error) {
      if (error.name === "NoModificationAllowedError") return false;
      throw error;
    }
    try {
      if ((await target.getFile()).size !== 0 || await reserved(name)) return false;
      await writer.write(bytes);
      await writer.close();
      writer = null;
    } finally { if (writer) await cancelWriter(writer); }

    // close publishes the bytes and releases the lock. Reopen the actual path and
    // lock it again before reading back, so a change in that gap never gets our data.
    const published = await dest.getFileHandle(name);
    const guard = await exclusiveWriter(published);
    try {
      const actual = await contents(published);
      if (actual.length !== bytes.length || !bytes.every((value, i) => value === actual[i])) {
        throw new Error("Restored file changed");
      }
      await restoreDetails(item, name);
      // No delete by name on either side. An interruption before this durable marker
      // leaves the original visible in Deleted scripts, even if the copy also exists.
      await idb.put(record(item.id), { ...item.stored, restoring: false, restoredAs: name });
      return true;
    } finally { await cancelWriter(guard); }
  }

  async function restore(id) {
    return forItem(id, async () => {
      const folder = await holding(false), dest = await dir();
      const item = await details(id);
      if (!folder || item.restoredAs) throw new Error("No longer in Deleted scripts");
      const handle = await folder.getFileHandle(id);
      await idb.put(record(id), { ...item.stored, restoring: true });
      const source = await exclusiveWriter(handle);
      let bytes;
      try { bytes = await contents(handle); }
      catch (error) { await cancelWriter(source); throw error; }
      await source.abort();
      for (let i = 0; i < 8; i++) {
        const name = freshName(item.name);
        if (name.toLowerCase() === item.name.toLowerCase() || await exists(dest, name) || await taken(name)) continue;
        const placed = await exclusive("script:" + name, () => forName(name, () => copyToFreeName(dest, name, bytes, item)));
        if (placed) return name;
      }
      throw new Error("No free script name");
    });
  }

  // Delete only starts its own timer. A later visit can clean up expired items.
  async function expire(newId) {
    const ids = newId ? [newId] : [];
    if (!newId) for await (const id of heldIds()) ids.push(id);
    if (!ids.length) return;
    const time = await clock();
    if (!Number.isSafeInteger(time) || time <= 0) return;
    for (const id of ids) {
      await forItem(id, async () => {
        const item = await idb.read(record(id)), folder = await holding(false);
        if (!folder || item?.id !== id || item.restoring || item.date == null || !(await exists(folder, id))) return;
        // Start on the first trustworthy reading AFTER the move, never backdate an offline deletion.
        if (!item.since) return idb.put(record(id), { ...item, since: time + precision });
        if (newId || !Number.isSafeInteger(item.since) || item.since <= 0 || time - item.since < RETENTION) return;
        // If storage refuses a write, keep the file and all its data.
        await idb.put(record(id), { ...item, checked: time });
        await folder.removeEntry(id);
        await idb.erase(record(id));
      });
    }
  }
  return { checkBlank, hold, list, hasDeleted, unfinished, restore, expire };
}
