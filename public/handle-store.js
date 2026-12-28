// The browser's own store for what a script keeps outside its file: file handles (the recent scripts), B-roll links,
// B-roll lists kept in the browser and the files' own ids (script-keys.js). One IndexedDB database, "script-editor",
// with one object store, "handles". `env` gives the browser's IndexedDB and local storage; tests pass stand-ins.
export function createHandleStore(env = globalThis) {
  function open() {
    return new Promise((res, rej) => {
      const r = env.indexedDB.open("script-editor", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("handles");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  // A failed read gives null, like nothing stored.
  async function get(k) {
    try {
      const db = await open();
      return await new Promise((res) => { const q = db.transaction("handles").objectStore("handles").get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); });
    } catch { return null; }
  }
  // Like get, but a failed read is an error, never "nothing stored" (the files' ids must not be written over, TOOLS-361).
  async function read(k) {
    const db = await open();
    // Nothing stored gives undefined; a link or list removed on purpose is a stored null.
    return new Promise((res, rej) => { const q = db.transaction("handles").objectStore("handles").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error || new Error("IndexedDB read failed")); });
  }
  // A failed write is an error (a B-roll list kept in the browser must not vanish silently). Several [key, value] pairs
  // are written in one transaction: all of them, or none.
  async function putAll(pairs) {
    const db = await open();
    await new Promise((res, rej) => {
      const t = db.transaction("handles", "readwrite"), s = t.objectStore("handles");
      t.oncomplete = res;
      t.onerror = t.onabort = () => rej(t.error || new Error("IndexedDB write failed"));
      try { for (const [k, v] of pairs) s.put(v, k); } catch (e) { rej(e); t.abort(); }
    });
  }
  const put = (k, v) => putAll([[k, v]]);
  // Like put, but only where nothing was ever stored, and looked at and written in one transaction, so no other tab
  // comes in between (the hand-over of old keys, script-keys.js). Gives whether it wrote.
  async function fill(k, v) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("handles", "readwrite"), s = t.objectStore("handles"), q = s.get(k);
      let wrote = false, failed = null;
      // A put that throws is kept for the answer: thrown from here it would only reach the window as an error.
      q.onsuccess = () => { if (q.result !== undefined) return; try { s.put(v, k); wrote = true; } catch (e) { failed = e; t.abort(); } };
      t.oncomplete = () => res(wrote);
      t.onerror = t.onabort = () => rej(failed || t.error || new Error("IndexedDB write failed"));
    });
  }
  // Like put, but a failed write gives false: optional storage stays usable; callers can check whether it was kept.
  async function set(k, v) {
    try {
      await put(k, v);
      return true;
    } catch { return false; }
  }
  // The names that still have a B-roll link stored (a cleared link is stored as null and doesn't count; the demo's
  // unlinked { none: true } does).
  async function linkedNames() {
    // Storage the browser blocks as a whole (local storage refuses too) never opens: no link or list can be read under
    // any name there, so none is reserved, as without browser saving (TOOLS-460). Any other failed open may come back
    // with its lists, and a read that starts and then fails, still refuses.
    let db;
    try { db = await open(); } catch (e) {
      try { void env.localStorage.length; } catch { return []; }
      throw e;
    }
    return new Promise((res, rej) => {
      const out = [], t = db.transaction("handles");
      const q = t.objectStore("handles").openCursor();
      q.onsuccess = () => {
        const c = q.result;
        if (!c) return;
        // A B-roll link, or a B-roll list kept in the browser (step K).
        if (typeof c.key === "string") {
          if (c.key.startsWith("broll:") && c.value != null) out.push(c.key.slice(6));
          else if (c.key.startsWith("brollList:") && c.value != null) out.push(c.key.slice(10));
        }
        c.continue();
      };
      // Naming needs every reservation. An incomplete read must never free the names it missed (TOOLS-436).
      q.onerror = () => rej(q.error || new Error("B-roll names could not be checked"));
      t.onerror = t.onabort = () => rej(t.error || new Error("B-roll names could not be checked"));
      t.oncomplete = () => res(out);
    });
  }
  // Keep the recovery record until the move succeeds. Read history in the same transaction
  // as the change so another tab's more recent entries survive.
  async function changeHandles(run) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction("handles", "readwrite", { durability: "strict" });
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error || new Error("Could not save script details"));
      const fail = error => { reject(error); t.abort(); };
      try { run(t.objectStore("handles"), fail); } catch (error) { fail(error); }
    });
  }
  const erase = key => changeHandles(s => s.delete(key));
  const editRecent = (change, pairs) => changeHandles((s, fail) => {
    // Queue all reads first. IndexedDB completes requests in order in this transaction.
    const expected = pairs.filter(pair => pair.length === 3).map(([key, , old]) => [s.get(key), old]);
    const last = s.get("last");
    const q = s.get("recent");
    q.onerror = () => fail(q.error);
    q.onsuccess = () => {
      try {
        for (const [request, old] of expected) {
          if (JSON.stringify(request.result ?? null) !== JSON.stringify(old ?? null)) throw new Error("B-roll changed");
        }
        const previous = last.result;
        const rows = q.result ?? (previous?.name ? [{ handle: previous, name: previous.name, at: 0 }] : []);
        s.put(change(rows), "recent");
        for (const [key, value] of pairs) s.put(value, key);
      } catch (error) { fail(error); }
    };
  });
  const keepDeleted = (key, value) => changeHandles(s => s.put(value, key));
  return { get, read, put, putAll, fill, set, linkedNames, editRecent, erase, keepDeleted };
}
