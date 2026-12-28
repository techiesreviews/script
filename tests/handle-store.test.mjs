import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHandleStore } from "../public/handle-store.js";

// A small stand-in for the browser's IndexedDB: one "handles" store kept in a Map. `fail` makes one step refuse.
function fakeBrowser(entries = []) {
  const stored = new Map(entries), fail = {};
  const indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => {
        if (fail.open) { request.error = new Error("open refused"); request.onerror(); return; }
        request.result = {
          transaction() {
            const transaction = { abort() { queueMicrotask(() => transaction.onabort?.()); } };
            const done = () => queueMicrotask(() => {
              if (fail.write === "error") { transaction.error = new Error("write refused"); transaction.onerror?.(); }
              else if (fail.write === "abort") transaction.onabort?.();
              else transaction.oncomplete?.();
            });
            transaction.objectStore = () => ({
              get(key) {
                const q = {};
                queueMicrotask(() => {
                  if (fail.read === key) { q.error = new Error("read refused"); q.onerror(); return; }
                  q.result = stored.get(key);
                  q.onsuccess?.();
                  done();
                });
                return q;
              },
              put(value, key) {
                if (fail.write === "throw") throw new Error("put refused");
                if (!fail.write) stored.set(key, value);
                done();
              },
              delete(key) { if (!fail.write) stored.delete(key); done(); },
              openCursor() {
                const q = {}, rows = [...stored];
                let at = 0;
                const next = () => queueMicrotask(() => {
                  if (fail.cursor && at === 1) { q.error = new Error("cursor refused"); q.onerror(); return; }
                  if (fail.abort && at === 1) { transaction.onabort?.(); return; }
                  const row = rows[at++];
                  q.result = row ? { key: row[0], value: row[1], continue: next } : null;
                  q.onsuccess();
                  if (!row) queueMicrotask(() => transaction.oncomplete?.());
                });
                next();
                return q;
              },
            });
            return transaction;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  };
  return { stored, fail, env: { indexedDB, localStorage: { length: 0 } } };
}

test("handle store: get gives what is stored, and null when nothing is stored or the read fails", async () => {
  const b = fakeBrowser([["recent", ["a.md"]]]), store = createHandleStore(b.env);
  assert.deepEqual(await store.get("recent"), ["a.md"]);
  assert.equal(await store.get("missing"), null);
  b.fail.read = "recent";
  assert.equal(await store.get("recent"), null);
  delete b.fail.read;
  b.fail.open = true;
  assert.equal(await store.get("recent"), null);
});

test("handle store: read tells nothing stored (undefined) from a stored null, and a failed read is an error", async () => {
  const b = fakeBrowser([["broll:a.md", null]]), store = createHandleStore(b.env);
  assert.equal(await store.read("broll:a.md"), null);
  assert.equal(await store.read("broll:b.md"), undefined);
  b.fail.read = "broll:a.md";
  await assert.rejects(store.read("broll:a.md"), /read refused/);
  delete b.fail.read;
  b.fail.open = true;
  await assert.rejects(store.read("broll:a.md"), /open refused/);
});

test("handle store: put keeps the value, and a failed write is an error", async () => {
  for (const outcome of ["error", "abort", "throw"]) {
    const b = fakeBrowser(), store = createHandleStore(b.env);
    await store.put("brollList:a.md", "# Shots\n");
    assert.equal(b.stored.get("brollList:a.md"), "# Shots\n");
    b.fail.write = outcome;
    const why = { error: /write refused/, abort: /IndexedDB write failed/, throw: /put refused/ }[outcome];
    await assert.rejects(store.put("brollList:a.md", "# Other\n"), why, outcome);
    assert.equal(b.stored.get("brollList:a.md"), "# Shots\n", `${outcome}: the old value stays`);
  }
});

test("handle store: putAll writes every pair, and a failed write is an error (TOOLS-656)", async () => {
  const b = fakeBrowser(), store = createHandleStore(b.env);
  await store.putAll([["broll:a.md", { name: "a" }], ["brollList:a.md", null]]);
  assert.deepEqual([...b.stored], [["broll:a.md", { name: "a" }], ["brollList:a.md", null]]);
  for (const outcome of ["error", "abort", "throw"]) {
    b.fail.write = outcome;
    await assert.rejects(store.putAll([["broll:a.md", null], ["brollList:a.md", null]]), outcome);
  }
});

test("handle store: set gives true when kept and false when the write fails", async () => {
  const b = fakeBrowser(), store = createHandleStore(b.env);
  assert.equal(await store.set("recent", []), true);
  for (const outcome of ["error", "abort", "throw"]) {
    b.fail.write = outcome;
    assert.equal(await store.set("recent", []), false, outcome);
  }
  delete b.fail.write;
  b.fail.open = true;
  assert.equal(await store.set("recent", []), false, "open");
});

test("handle store: fill writes only where nothing was ever stored, and says whether it wrote", async () => {
  const b = fakeBrowser([["id:a", "kept"], ["id:cleared", null]]), store = createHandleStore(b.env);
  assert.equal(await store.fill("id:a", "new"), false);
  assert.equal(b.stored.get("id:a"), "kept");
  assert.equal(await store.fill("id:cleared", "new"), false, "a stored null counts as stored");
  assert.equal(b.stored.get("id:cleared"), null);
  assert.equal(await store.fill("id:b", "new"), true);
  assert.equal(b.stored.get("id:b"), "new");
  b.fail.write = "throw";
  await assert.rejects(store.fill("id:c", "new"), /put refused/, "a put that throws reaches the caller");
  assert.equal(b.stored.has("id:c"), false);
});

test("handle store: linkedNames lists the names with a B-roll link or list, skipping cleared ones", async () => {
  const b = fakeBrowser([
    ["broll:first.md", { name: "first-shots.md" }],
    ["brollList:Only-list.md", "# Old shots\n"],
    ["broll:demo.md", { none: true }],
    ["broll:cleared.md", null],
    ["brollList:cleared.md", null],
    ["recent", []],
    [7, "not a name"],
  ]);
  assert.deepEqual(await createHandleStore(b.env).linkedNames(), ["first.md", "Only-list.md", "demo.md"]);
});

test("handle store: linkedNames refuses when the read fails, unless the browser blocks all site storage", async () => {
  const b = fakeBrowser([["broll:a.md", {}], ["broll:b.md", {}]]), store = createHandleStore(b.env);
  b.fail.cursor = true;
  await assert.rejects(store.linkedNames(), /cursor refused/);
  delete b.fail.cursor;
  b.fail.abort = true;
  await assert.rejects(store.linkedNames(), /B-roll names could not be checked/, "a read cut short frees no names");
  delete b.fail.abort;
  b.fail.open = true;
  await assert.rejects(store.linkedNames(), /open refused/, "local storage still works, so the names are unknown");
  Object.defineProperty(b.env, "localStorage", { get() { throw new Error("storage blocked"); } });
  assert.deepEqual(await store.linkedNames(), [], "blocked storage reserves no names");
});

// app.js takes its seven names from one line; a swap there (say read for get) would turn a failed read into "nothing stored".
test("handle store: app.js gives each of its storage names the matching call", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const line = source.split("\n").filter((l) => l.includes("= createHandleStore("));
  assert.equal(line.length, 1, "app.js makes the store once");
  const calls = { get: "get", read: "read", put: "put", putAll: "putAll", fill: "fill", set: "set", linkedNames: "linkedNames" };
  const context = vm.createContext({ createHandleStore: () => calls });
  vm.runInContext(`${line[0].replace(/^\s*const /, "var ")}`, context);
  const names = { idbGet: "get", idbRead: "read", idbPut: "put", idbPutAll: "putAll", idbFill: "fill", idbSet: "set", idbLinkedNames: "linkedNames" };
  for (const [name, call] of Object.entries(names)) assert.equal(context[name], call, name);
});

test("recovery changes only the chosen history row and its B-roll in one transaction", async () => {
  const b = fakeBrowser([["recent", ["a", "b"]], ["deletedScript:1", "saved"]]);
  const storage = createHandleStore(b.env);
  await storage.editRecent(rows => rows.filter(n => n !== "a"), [["broll:a", null]]);
  assert.deepEqual(b.stored.get("recent"), ["b"]);
  assert.equal(b.stored.get("broll:a"), null);
  b.fail.write = "abort";
  await assert.rejects(storage.editRecent(() => [], []));
  await assert.rejects(storage.erase("deletedScript:1"));
  assert.equal(b.stored.get("deletedScript:1"), "saved");
  delete b.fail.write;
  await storage.erase("deletedScript:1");
  assert.ok(!b.stored.has("deletedScript:1"));
});

test("recovery refuses a newer B-roll value in the transaction before changing any keys", async () => {
  const b = fakeBrowser([["recent", ["a"]], ["brollList:a", "later"]]);
  const storage = createHandleStore(b.env);
  await assert.rejects(storage.editRecent(() => [], [["brollList:a", null, "original"]]));
  assert.equal(b.stored.get("brollList:a"), "later");
  assert.deepEqual(b.stored.get("recent"), ["a"]);
  await assert.rejects(storage.editRecent(() => [], [["brollList:a", "restored", null]]));
  assert.equal(b.stored.get("brollList:a"), "later");
});
