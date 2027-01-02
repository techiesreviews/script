import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readUnsaved } from "../public/unsaved.js";
import { mountUnsaved } from "../public/unsaved-page.js";

const page = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");

function control() {
  return {
    children: [], hidden: false, textContent: "", focus() { this.focused = true; },
    append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; },
    click() { return this.onclick(); },
  };
}

export async function openReader(load) {
  const controls = Object.fromEntries([...page("unsaved.html").matchAll(/ id="([^"]+)"/g)].map(m => [m[1], control()]));
  const doc = { getElementById: id => controls[id], createElement: control };
  const downloads = [];
  await mountUnsaved(doc, load, (blob, filename) => downloads.push({ blob, filename }));
  const buttons = () => controls.copies.children.map(li => li.children[0]);
  return { ...controls, buttons, downloads };
}

// Model a fresh connection for each read. A transaction sees one snapshot.
// Count forbidden operations even when the reader catches the exception.
export function fixture(records = [], slots = []) {
  const local = new Map(slots.map(([k, v]) => ["script-editor:" + k, JSON.stringify(v)]));
  const rows = new Map(structuredClone(records));
  const calls = { opens: 0, closed: 0, writes: 0, aborted: 0, transactions: 0 };
  const write = () => { calls.writes++; throw Error("Unexpected write"); };
  const localStorage = {
    get length() { return local.size; },
    key: i => [...local.keys()][i] ?? null, getItem: k => local.get(k) ?? null,
    setItem: write, removeItem: write, clear: write,
  };
  const locks = { query: async () => ({ held: [], pending: [] }) };
  const indexedDB = {
    async databases() { return [{ name: "script-editor", version: 1 }]; },
    deleteDatabase: write,
    open(database, version) {
      if (database !== "script-editor" || version !== undefined) write();
      calls.opens++;
      const open = { transaction: { abort() { calls.aborted++; } } };
      const db = {
        version: 1, close() { calls.closed++; },
        createObjectStore: write, deleteObjectStore: write,
        transaction(store, mode) {
          if (store !== "handles" || mode !== "readonly") write();
          calls.transactions++;
          const snapshot = structuredClone(rows);
          const tx = { objectStore: () => api };
          let count = 0;
          function request(value, key) {
            const req = {};
            count++;
            queueMicrotask(() => {
              if (indexedDB.fault === "stalled") return;
              if (indexedDB.fault === "early") return tx.oncomplete();
              if (key !== undefined && key === indexedDB.damaged) {
                let kept = false;
                req.onerror({ preventDefault() { kept = true; }, stopPropagation() {} });
                if (!kept) return tx.onabort();
              } else {
                req.result = value;
                req.onsuccess();
              }
              if (--count === 0) {
                if (indexedDB.fault === "abort") tx.onabort(); else tx.oncomplete();
              }
            });
            return req;
          }
          const api = { getAllKeys: () => request([...snapshot.keys()]), get: k => request(snapshot.get(k), k),
            put: write, add: write, clear: write, delete: write };
          return tx;
        },
      };
      indexedDB.late = () => { open.result = db; open.onsuccess(); };
      queueMicrotask(() => {
        if (indexedDB.fault === "upgrade") { open.onupgradeneeded(); return open.onerror(); }
        if (indexedDB.fault === "blocked") return open.onblocked();
        if (indexedDB.fault === "newer") db.version = 2;
        indexedDB.late();
      });
      return open;
    },
  };
  const env = { localStorage, indexedDB, locks };
  const scan = async () => {
    const result = await readUnsaved(env, 100);
    assert.equal(calls.writes, 0);
    return result;
  };
  return { env, rows, local, calls, scan };
}
