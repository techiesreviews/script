// The holding directory is a sibling of scripts, never part of its inventory or export.
// Only its files count as deleted. The record is durable before the file enters and until it leaves.
export const RETENTION = 30 * 24 * 60 * 60 * 1000;
const record = id => "deletedScript:" + id;
const link = name => "broll:" + name;
const listKey = name => "brollList:" + name;
const validId = id => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);

// Never expire on the device clock alone. A stale response, an offline tab or a large clock
// discrepancy postpones cleanup. No script information leaves the browser.
export async function trustedTime(request = fetch, localTime = Date.now()) {
  try {
    const reply = await request("/?date=" + crypto.randomUUID(), {
      method: "HEAD", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    const date = Date.parse(reply.headers.get("Date"));
    if (reply.ok && Number(reply.headers.get("Age")) === 0 && Math.abs(date - localTime) < 120000) return date;
  } catch { /* try again next visit */ }
  return null;
}

async function exists(folder, name) {
  try { await folder.getFileHandle(name); return true; }
  catch (e) { if (e.name === "NotFoundError") return false; throw e; }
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

  // Called inside the script's exclusive lock. A crash before move leaves the original in place.
  // After move the bytes at the instant of the move are recoverable, even for an outside writer.
  async function hold(chosen, verify) {
    const { name, shared } = chosen, id = crypto.randomUUID();
    return forItem(id, () => forName(name, async () => {
      const folder = await holding(true);
      if (await exists(folder, id) || await idb.read(record(id))) throw new Error("Recovery id in use");
      const history = (await idb.read("recent"))?.find(r => r.browser && r.name === name);
      const item = {
        id, name, date: now(), history, local: localCopies(name),
        link: await idb.read(link(name)), list: await idb.read(listKey(name)),
      };
      const summary = { id, name, date: item.date };
      await idb.put(record(id), item);
      try {
        const handle = await verify();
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
          }
        }
      } catch { /* keep both copies on uncertainty, as after a restart */ }
      return summary;
    }));
  }

  // If the browser kept the file but lost the index, still offer its words. An unknown
  // date cannot start expiry. A failed read propagates so a retry can recover the details.
  async function details(id) {
    return await idb.read(record(id)) ?? { id, name: "Recovered-" + id + ".md", date: null, local: [] };
  }

  async function heldIds() {
    const folder = await holding(false);
    const ids = [];
    if (folder) for await (const file of folder.values()) {
      if (file.kind === "file" && validId(file.name)) ids.push(file.name);
    }
    return ids;
  }

  async function list() {
    const items = [];
    for (const id of await heldIds()) {
      const item = await details(id);
      if (item.id === id) items.push({ id, name: item.name, date: item.date });
    }
    return items.sort((a, b) => b.date - a.date);
  }

  async function restore(id) {
    return forItem(id, async () => {
      const folder = await holding(false), dest = await dir();
      const item = await details(id);
      if (!folder || item?.id !== id) throw new Error("No longer in Deleted scripts");
      const handle = await folder.getFileHandle(id);
      if (typeof handle.move !== "function") throw new Error("Move unavailable");
      const stem = item.name.replace(/\.[^.]+$/, "");
      for (let i = 0; i < 1000; i++) {
        const name = i ? stem.slice(0, 100) + "-restored-" + i + item.name.slice(stem.length) : item.name;
        if (await exists(dest, name) || await taken(name)) continue;
        const placed = await exclusive("script:" + name, () => forName(name, async () => {
          if (await exists(dest, name) || localCopies(name).length || await idb.read(link(name)) != null ||
            await idb.read(listKey(name)) != null) return false;
          // Place metadata first. On interruption the holding copy is still complete, and
          // another restore skips any names with partially restored data.
          const written = [];
          try {
            for (const [prefix, raw] of item.local) {
              local.write(prefix + name, raw);
              written.push([prefix + name, raw]);
            }
            await idb.editRecent(rows => {
              const row = { ...item.history, name, browser: true, at: item.history?.at ?? item.date ?? now() };
              return [row, ...rows.filter(r => !(r.browser && r.name === name))];
            }, [[link(name), item.link ?? null, null], [listKey(name), item.list ?? null, null]]);
          } catch (error) {
            // A partial quota failure must not fill more storage on each retry.
            if (!(await exists(dest, name))) {
              for (const [key, raw] of written) if (local.read(key) === raw) local.remove(key);
            }
            throw error;
          }
          if (await exists(dest, name)) return false;
          await handle.move(dest, name);
          return true;
        }));
        if (placed) {
          await idb.erase(record(id)).catch(() => {});
          return name;
        }
      }
      throw new Error("No free script name");
    });
  }

  // Delete only starts its own timer. A later visit can clean up expired items.
  async function expire(newId) {
    const ids = newId ? [newId] : await heldIds();
    if (!ids.length) return;
    const time = await clock();
    if (!Number.isSafeInteger(time) || time <= 0) return;
    for (const id of ids) {
      await forItem(id, async () => {
        const item = await idb.read(record(id)), folder = await holding(false);
        if (!folder || item?.id !== id || !(await exists(folder, id))) return;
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
  return { hold, list, restore, expire };
}
