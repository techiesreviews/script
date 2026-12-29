import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHandleStore } from "../public/handle-store.js";
import { functionSource } from "./helpers.mjs";

// Exercise the app's history boundary with storage failures, without starting its UI.
const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const functions = ["sameFile", "storedRecent", "recentScripts", "anySame", "without", "updateRecent"].map(functionSource).join("\n");
const handle = (name) => ({ name, isSameEntry: async (other) => other.name === name });
const row = (name) => ({ handle: handle(name), name, at: 1 });

function fixture(entries = []) {
  const stored = new Map(entries), fail = {}, dropped = [], asides = [];
  let opens = 0;
  const indexedDB = {
    open() {
      const nth = ++opens;
      const request = {};
      queueMicrotask(() => {
        if (fail.open === true || fail.open === nth) { request.error = new Error("open refused"); request.onerror(); return; }
        request.result = {
          transaction() {
            const transaction = {};
            transaction.objectStore = () => ({
              get(key) {
                const request = {};
                queueMicrotask(() => {
                  if (fail.read === key) { request.error = new Error("read refused"); request.onerror(); }
                  else { request.result = stored.get(key); request.onsuccess(); }
                });
                return request;
              },
              put(value, key) {
                if (fail.write === "throw") throw new Error("put refused");
                queueMicrotask(() => {
                  if (fail.write) {
                    transaction.error = fail.write === "abort" ? null : new Error("write refused");
                    if (fail.write === "error") transaction.onerror?.();
                    transaction.onabort?.();
                  } else { stored.set(key, value); transaction.oncomplete?.(); }
                });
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
  // The browser store as app.js makes it (handle-store.js), on the stand-in IndexedDB.
  const { get: idbGet, read: idbRead, put: idbPut, set: idbSet } = createHandleStore({ indexedDB });
  const context = vm.createContext({ idbGet, idbRead, idbPut, idbSet, recentChanged() {}, asides, isOpening: () => false, dropKept: (h) => dropped.push(h.name), browserScripts: async () => [] });
  const recentActions = source.slice(source.indexOf("const remember = (handle"), source.indexOf("\n\n", source.indexOf("const remember = (handle")));
  vm.runInContext(`const RECENT_MAX = 20; let recentQueue = Promise.resolve(), lastHandle = null;\n${functions}\n${recentActions}`, context);
  const run = (code) => vm.runInContext(code, context);
  const update = (change) => { context.change = change; return run("updateRecent(change)"); };
  const names = async () => Array.from(await run("recentScripts()"), (r) => r.name);
  return { stored, fail, dropped, asides, context, run, update, names };
}

test("recent history: failed writes report failure, retain rows and kept scripts, and allow the next update", async () => {
  for (const outcome of ["error", "abort", "throw", "open", "write-open"]) {
    const old = row("a.md"), next = row("b.md"), f = fixture([["recent", [old]]]);
    f.asides.push({ handle: old.handle, doc: "retained background state" });
    f.context.oldHandle = old.handle;
    f.run("lastHandle = oldHandle");
    if (outcome === "open") f.fail.open = true;
    else if (outcome === "write-open") f.fail.open = 2;
    else f.fail.write = outcome;
    const result = await Promise.race([
      f.update(() => [next]).then(() => "fulfilled", () => "rejected"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 100)),
    ]);
    assert.equal(result, "rejected", outcome);
    assert.equal(f.run("lastHandle.name"), "a.md", "no persisted-success state on failure");
    assert.deepEqual(f.dropped, [], "no success-dependent cleanup");
    delete f.fail.open;
    delete f.fail.write;
    assert.deepEqual(await f.names(), ["a.md"]);
    await f.update((list) => [next, ...list]);
    assert.deepEqual(await f.names(), ["b.md", "a.md"], "the queue recovers");
    assert.equal(f.asides[0].doc, "retained background state");
  }
});

test("recent history: failed reads never replace unread rows, and a healthy retry preserves them", async () => {
  for (const key of ["recent", "last"]) {
    const old = row("a.md"), next = row("b.md");
    const f = fixture(key === "last" ? [["last", old.handle]] : [["recent", [old]]]);
    f.fail.read = key;
    let changed = false;
    const outcome = await f.update((list) => { changed = true; return [next, ...list]; }).then(() => "fulfilled", () => "rejected");
    assert.equal(outcome, "rejected", key);
    assert.equal(changed, false, "an unread inventory never reaches the change callback");
    delete f.fail.read;
    assert.deepEqual(await f.names(), ["a.md"], "the old history remains readable");
    await f.update((list) => [next, ...list]);
    assert.deepEqual(await f.names(), ["b.md", "a.md"]);
  }
});

test("recent history: an empty store accepts entries, keeps newest first within 20, and forget only removes its row", async () => {
  const f = fixture();
  for (let i = 0; i < 22; i++) {
    f.context.file = handle(`${i}.md`);
    await f.run("remember(file)");
  }
  assert.deepEqual(await f.names(), Array.from({ length: 20 }, (_, i) => `${21 - i}.md`));
  f.context.file = handle("8.md");
  await f.run("remember(file)");
  assert.deepEqual((await f.names()).slice(0, 3), ["8.md", "21.md", "20.md"]);
  await f.run("forget(file)");
  assert.equal((await f.names()).length, 19);
  assert.equal((await f.names()).includes("8.md"), false);
});

test("recent history: a thrown change rejects its caller without poisoning the next queued turn", async () => {
  const f = fixture([["recent", [row("a.md")]]]);
  const broken = f.update(() => { throw new Error("change refused"); });
  const retry = f.update((list) => [row("b.md"), ...list]);
  await assert.rejects(broken, /change refused/);
  await retry;
  assert.deepEqual(await f.names(), ["b.md", "a.md"]);
});

test("recent history: optional display still falls back on read failure, without writing its fallback", async () => {
  const f = fixture([["recent", [row("a.md")]]]);
  f.context.browserScripts = async () => [{ ...row("browser.md"), browser: true }];
  f.fail.read = "recent";
  assert.deepEqual(await f.names(), ["browser.md"]);
  await assert.rejects(f.update(() => []), /read refused/);
  delete f.fail.read;
  assert.deepEqual(await f.names(), ["a.md", "browser.md"]);
});

test("optional storage writes report success or failure and settle even when only abort fires", async () => {
  const f = fixture();
  assert.equal(await f.run('idbSet("recent", [])'), true);
  for (const outcome of ["error", "abort", "throw"]) {
    f.fail.write = outcome;
    assert.equal(await f.run('idbSet("recent", [])'), false, outcome);
  }
});

test("a successful move to holding leaves cleanup to the recovery transaction", async () => {
  const old = { ...row("browser.md"), browser: true };
  const f = fixture([["recent", [{ name: old.name, at: 1, browser: true }]]]);
  const kept = { handle: old.handle, doc: "retained words and asks", writes: Promise.resolve() };
  let deleted = false, keysDropped = false;
  f.context.browserScripts = async () => [old];
  f.context.keptFor = async () => kept;
  f.context.saving = { idle: async () => {} };
  let letGo = false; // this tab's own hold on a script kept aside: it would refuse its own delete
  f.context.holdOpen = async () => { letGo = true; };
  f.context.copies = { elsewhere: async () => false, remove: async () => { assert.equal(letGo, true); deleted = true; return true; } };
  f.context.nameShared = async () => false;
  f.context.dropKeys = () => { keysDropped = true; };
  f.context.entry = old;
  f.run(`const deleting = [];\n${functionSource("deleteBrowserScript")}`);
  f.fail.read = "recent";
  assert.equal(await f.run("deleteBrowserScript(entry)"), true);
  assert.equal(kept.gone, true);
  assert.deepEqual(f.dropped, [old.name]);
  assert.equal(deleted, true);
  assert.equal(keysDropped, false);
  assert.equal(f.run("deleting.length"), 0);
});

test("a browser script another tab has open is not deleted, and nothing of it goes (TOOLS-656)", async () => {
  const old = { ...row("browser.md"), browser: true };
  // Open there already, or opened there while the delete waited for this tab's own saves.
  for (const [copies, letGo] of [[{ elsewhere: async () => true, remove: async () => assert.fail("not tried") }, false], [{ elsewhere: async () => false, remove: async () => false }, true]]) {
    const f = fixture([["recent", [{ name: old.name, at: 1, browser: true }]]]);
    const kept = { handle: old.handle, browser: true, writes: Promise.resolve() }, saved = [], held = [];
    f.asides.push(kept);
    f.context.saveKept = (s) => saved.push([s, s.gone]);
    f.context.browserScripts = async () => [old];
    f.context.keptFor = async () => kept;
    f.context.dropKept = () => f.asides.splice(0);
    f.context.renderKept = () => {};
    f.context.saving = { idle: async () => {} };
    f.context.scriptsDir = async () => ({ removeEntry: async () => assert.fail("deleted") });
    f.context.nameShared = async () => false;
    f.context.dropKeys = () => assert.fail("its keys went");
    f.context.copies = copies;
    f.context.holdOpen = async () => held.push(f.asides.filter((s) => !s.gone).length);
    f.context.entry = old;
    f.run(`const deleting = [];\n${functionSource("deleteBrowserScript")}`);
    assert.equal(await f.run("deleteBrowserScript(entry)"), false);
    assert.deepEqual([f.asides[0], !!kept.gone, f.run("deleting.length")], [kept, false, 0]);
    assert.deepEqual(saved, letGo ? [[kept, false]] : [], "what the agent changed while the delete waited is saved after all");
    assert.deepEqual(held, letGo ? [0, 1] : [], "let go for the delete, and held again");
    assert.deepEqual(await f.names(), ["browser.md"]);
  }
});

test("optional history failure never blocks cleanup of the browser copy after Save as", async () => {
  const f = fixture([["recent", [row("browser.md")]]]);
  const moved = [];
  f.context.holdOpen = async () => {};
  f.context.copies = { afterMove: (name, words) => moved.push([name, words]) };
  f.context.file = handle("disk.md");
  f.context.was = handle("browser.md");
  const start = source.indexOf("    placed(handle");
  const end = source.indexOf("\n    },", start);
  f.run(`function ${source.slice(start, end).trimStart()}\n}`);
  f.fail.write = "error";
  f.run('placed(file, { was, words: "the saved words" })');
  await f.run("recentQueue");
  await new Promise(setImmediate);
  assert.deepEqual(moved, [["browser.md", "the saved words"]]);
});

test("only successful history writes notify open menus", async () => {
  const f = fixture();
  let changes = 0;
  f.context.recentChanged = () => { changes++; };
  f.context.file = handle("draft.md");
  await f.run("remember(file)");
  assert.equal(changes, 1);
  f.fail.write = "abort";
  await assert.rejects(f.run("forget(file)"), /Recent history could not be kept/);
  assert.equal(changes, 1);
  delete f.fail.write;
  await f.run("forget(file)");
  assert.equal(changes, 2);
});

test("a title rename refreshes menus once after history succeeds or fails", async () => {
  for (const ok of [true, false]) {
    const f = fixture(), events = [], file = { name: "old.md", move() {} };
    Object.assign(f.context, {
      state: { handle: file, name: file.name, inBrowser: true, doc: {} },
      Doc: { scriptFileName: () => "new.md", titleFileName: () => "new.md" },
      nameTaken: async () => () => false, LATER_MS: 1,
      saving: { drafts: { ready: async () => () => {}, move() {} } },
      moveKeys: async (from, to, move) => move(), holdOpen() {}, renderTop() {},
      idbSet: async () => { events.push("write"); return ok; },
      recentChanged: (notice) => events.push({ ...notice }),
      files: { rename: async () => { events.push("rename"); return true; } },
    });
    f.run(functionSource("watchBrowserScripts") + "\n" + functionSource("followTitle"));
    const change = f.run("const copies = watchBrowserScripts(files); followTitle(state.handle)");
    if (ok) await change;
    else await assert.rejects(change, /Recent history could not be kept/);
    assert.deepEqual(events, ["rename", "write", { type: "renamed", from: "old.md", to: "new.md" }]);
  }
});
