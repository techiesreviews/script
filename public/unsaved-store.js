// Recovery never opens the editor's normal store. Its first open can create a
// database. A read here must also work before the editor has ever run.
const prefix = "script-editor:";
const tabLock = prefix + "file-in-use:tab:";
// What the editor keeps in local storage and in IndexedDB. The first of each pair can hold words that are in no file, or
// says something about them. The second holds settings, B-roll and history. Anything else is a kind this page does not
// know, and is counted. tests/unsaved.test.mjs checks both against every place in the editor that stores something.
const LOCAL = [/^(?:tabDraft:|draft:|restoredTitle:|movedCopies$)/,
  /^(?:me|view|boldStyle|askHistory|agent|pairedBefore|voiceGuide|brollOpen|movedCopyPrints|movedCopyTimes|cues)$|^(?:cues|brollList|helperWrote|prompterMissed):/];
const RECORDS = [/^(?:pendingScript:|deletedScript:|fileIds$)/, /^(?:recent|last|fileIdsSince|blank-check)$|^(?:broll|brollList|pendingRestore):/];
const unknown = ([ours, other], key) => !ours.test(key) && !other.test(key);

function localCopies(storage) {
  const size = storage.length, seen = new Set(), slots = new Map();
  let others = 0;
  for (let i = 0; i < size; i++) {
    const key = storage.key(i);
    if (typeof key !== "string" || seen.has(key)) throw Error();
    seen.add(key);
    if (!key.startsWith(prefix)) continue;
    const slot = key.slice(prefix.length);
    if (unknown(LOCAL, slot)) others++;
    if (!LOCAL[0].test(slot)) continue;
    const raw = storage.getItem(key);
    if (raw === null) throw Error();
    slots.set(slot, raw);
  }
  if (size !== storage.length) throw Error();
  return { slots, others };
}

// Never request a newer version. If the database vanished since enumeration,
// abort creation, including when a blocked request wakes after the deadline.
function records(indexedDB, timeout) {
  return new Promise((resolve, reject) => {
    const rows = new Map();
    let done = false, others = 0;
    function finish(ok) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (ok) resolve({ rows, others }); else reject(Error());
    }
    const fail = () => finish(false);
    const timer = setTimeout(fail, timeout);
    Promise.resolve().then(() => indexedDB.databases()).then(list => {
      if (done) return;
      const info = list.find(entry => entry.name === "script-editor");
      if (!info) return finish(true);
      if (info.version !== 1) return fail();
      const request = indexedDB.open(info.name);
      request.onerror = request.onblocked = fail;
      request.onupgradeneeded = () => { request.transaction.abort(); fail(); };
      request.onsuccess = () => {
        const db = request.result;
        try {
          if (done || db.version !== 1) return fail();
          const tx = db.transaction("handles", "readonly");
          tx.onerror = tx.onabort = fail;
          let expected = -1;
          tx.oncomplete = () => finish(rows.size === expected);
          const store = tx.objectStore("handles"), keys = store.getAllKeys();
          keys.onerror = fail;
          keys.onsuccess = () => {
            if (done) return;
            try {
              // No B-roll links or recent scripts by name. The files' ids only give a copy its file's name.
              const found = keys.result.filter(k => typeof k === "string" && RECORDS[0].test(k));
              others = keys.result.filter(k => typeof k !== "string" || unknown(RECORDS, k)).length;
              expected = found.length;
              for (const key of found) {
                const get = store.get(key);
                // One value the browser can't read back counts as damaged. The others stay readable.
                get.onerror = event => { event.preventDefault(); event.stopPropagation(); rows.set(key, undefined); };
                get.onsuccess = () => { if (!done) rows.set(key, get.result); };
              }
            } catch { fail(); }
          };
        } catch { fail(); }
        finally { db.close(); }
      };
    }).catch(fail);
  });
}

async function busyTabs(locks, timeout) {
  let timer;
  try {
    const { held, pending } = await Promise.race([
      locks.query(), new Promise((_, reject) => { timer = setTimeout(reject, timeout); }),
    ]);
    return new Set([...held, ...pending].map(lock => lock.name)
      .filter(name => name.startsWith(tabLock)).map(name => name.slice(tabLock.length)));
  } finally { clearTimeout(timer); }
}

export async function readSlots(env, timeout) {
  const { slots: local, others } = localCopies(env.localStorage);
  const { rows: db, others: more } = await records(env.indexedDB, timeout);
  const tabs = [...local.keys(), ...db.keys()].some(k => /^(?:tabDraft|deletedScript):/.test(k));
  const busy = tabs ? await busyTabs(env.locks, timeout) : new Set();
  // Local storage has no transaction shared with IndexedDB. Reject even a
  // same-length replacement during a scan. The result is only a snapshot.
  const { slots: after } = localCopies(env.localStorage);
  if (local.size !== after.size || [...local].some(([k, v]) => after.get(k) !== v)) throw Error();
  return { local, db, busy, others: others + more };
}
