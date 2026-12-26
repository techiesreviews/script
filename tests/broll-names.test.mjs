import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { underFreeName } from "../public/saving.js";
import * as Doc from "../public/doc.js";
import { createHandleStore } from "../public/handle-store.js";

// Run the app's naming boundary with IndexedDB failures, without starting its UI.
const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source)?.index;
  assert.notEqual(start, undefined, name);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}

// `blocked`: the browser blocks the site's storage as a whole, so local storage refuses too (TOOLS-460).
function fixture({ blocked = false } = {}) {
  const stored = new Map([
    ["broll:first.md", { name: "first-shots.md" }],
    ["broll:Orphan.md", { name: "orphan-shots.md" }],
    ["brollList:Only-list.md", "# Old shots\n"],
    ["broll:cleared.md", null],
    ["brollList:cleared.md", null],
  ]);
  const fail = {}, loaded = [], notices = [], renamed = [], created = [];
  const state = { doc: Doc.parse("# Orphan\n\nKeep my words.\n"), name: "current.md", inBrowser: true, handle: { name: "current.md", move() {} } };
  const indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => {
        if (fail.at === "open") { request.error = new Error("open refused"); request.onerror(); return; }
        request.result = { transaction() {
          if (fail.at === "transaction") throw new Error("transaction refused");
          const transaction = {};
          transaction.objectStore = () => ({ openCursor() {
            const request = {}, entries = [...stored];
            let at = 0;
            const next = () => queueMicrotask(() => {
              if (at === 1 && fail.at === "cursor") { request.error = new Error("cursor refused"); request.onerror(); transaction.onerror?.(); return; }
              if (at === 1 && fail.at === "abort") { transaction.onabort?.(); return; }
              const entry = entries[at++];
              request.result = entry ? { key: entry[0], value: entry[1], continue: next } : null;
              request.onsuccess();
              if (!entry) queueMicrotask(() => {
                if (fail.at === "late-abort") transaction.onabort?.();
                else transaction.oncomplete?.();
              });
            });
            next();
            return request;
          } });
          return transaction;
        } };
        request.onsuccess();
      });
      return request;
    },
  };
  const sandbox = {
    indexedDB, Doc, state, browserSaving: true, askedSeq: 0, making: 0, underFreeName,
    recentScripts: async () => [], copies: { names: () => [], rename: async (...args) => renamed.push(args) }, SAMPLE: { name: "demo.md" },
    LS: "script:", listKey: (name) => "brollList:" + name, localStorage: { length: 0 }, saving: { drafts: { all: () => [], ready: async () => () => {}, move() {} } }, wordsKept: async () => true,
    createBrowserScript: async (...args) => { created.push(args); throw new Error("file creation refused"); },
    askingToOpen: null, together: null, busyChoice: () => "", isDirty: () => false, scriptProblem: () => "",
    openProblem: (name) => notices.push(name),
    loadText: (...args) => loaded.push(args), renderTop() {}, renderAll() {}, renderDerived() {}, selectTitle() {},
    moveKeys: async (from, to, place) => place(), LATER_MS: 1, updateRecent: async () => {}, holdOpen() {}, renderSaveState() {}, persistDraft() {},
  };
  if (blocked) Object.defineProperty(sandbox, "localStorage", { get() { throw new Error("storage blocked"); } });
  // The browser store as app.js makes it (handle-store.js): the stand-in IndexedDB, and local storage read from the sandbox.
  sandbox.idbLinkedNames = createHandleStore(sandbox).linkedNames;
  const context = vm.createContext(sandbox);
  vm.runInContext(`let brollKeys = Promise.resolve();\n${["keyed", "nameTaken", "newScript", "makeScript", "followTitle", "openBlockers", "replaceScript", "openScript"].map(functionSource).join("\n")}\nvar numbers = 0, takeNumber = () => (askedSeq = ++numbers), isNewest = (mine) => mine === askedSeq, OVERTAKEN = "Another script opened meanwhile. Try again.";`, context);
  return { fail, stored, state, loaded, notices, renamed, created, run: (code) => vm.runInContext(code, context) };
}

test("B-roll names: a failed read, or an open that fails while site storage still works, never approves a new or renamed script name; the queue recovers", async () => {
  for (const outcome of ["open", "cursor", "transaction", "abort", "late-abort"]) {
    const f = fixture(), before = [...f.stored];
    f.fail.at = outcome;
    const result = await Promise.race([
      f.run("nameTaken()").then((taken) => Doc.scriptFileName("", Doc.parse("# Orphan\n"), taken), () => "rejected"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 100)),
    ]);
    assert.equal(result, "rejected", `${outcome}: unknown reservations must stop naming`);
    await assert.rejects(f.run("followTitle(state.handle)"));
    await assert.rejects(f.run("openScript({ markdown: '# Orphan\\n' })"));
    assert.deepEqual(f.renamed, [], "no file rename before reservations are known");
    assert.deepEqual(f.created, [], "no agent-created file before reservations are known");
    assert.deepEqual(f.loaded, [], "no agent fallback opens under an unchecked name");
    assert.equal(f.state.name, "current.md");
    delete f.fail.at;
    const taken = await f.run("nameTaken('current.md')");
    assert.equal(Doc.scriptFileName("", Doc.parse("# Orphan\n"), taken), "orphan-2.md");
    assert.equal(Doc.titleFileName("current.md", Doc.parse("# Only list\n"), taken), "only-list-2.md");
    assert.equal(taken("ORPHAN.MD"), true, "a retained link reserves its name in any capitals");
    assert.equal(taken("ONLY-LIST.MD"), true, "an IndexedDB-only list reserves its name");
    assert.equal(taken("cleared.md"), false, "cleared records still free their names");
    assert.equal(taken("demo.md"), true, "the demo keeps its name");
    assert.deepEqual([...f.stored], before, "discovery changes no links or kept lists");
  }
});

test("New script: an unread reservation leaves the current script alone instead of opening a colliding fallback", async () => {
  // A read that breaks partway, and an open that fails while site storage still works (it may come back with the list).
  for (const outcome of ["cursor", "open"]) {
    const f = fixture(), doc = f.state.doc;
    f.stored.set("brollList:untitled-script.md", "# Someone else's shots\n");
    f.fail.at = outcome;
    await f.run("newScript()");
    assert.deepEqual(f.loaded, [], `${outcome}: no fallback opens under an unchecked name`);
    assert.equal(f.state.doc, doc);
    assert.equal(f.state.name, "current.md");
    assert.deepEqual(f.notices, ["a new script"], `${outcome}: the existing failed-open notice reports the failure`);
    assert.equal(f.stored.get("brollList:untitled-script.md"), "# Someone else's shots\n");
  }
});

test("New script: a file-creation failure still falls back to an unsaved script, using its checked name", async () => {
  const f = fixture();
  f.stored.set("brollList:untitled-script.md", "# Someone else's shots\n");
  await f.run("newScript()");
  assert.equal(f.loaded[0][1].name, "untitled-script-2.md");
  assert.equal(f.loaded[0][1].fresh, true);
});

// A browser that blocks site storage can't open the database at all (TOOLS-460): no list can be read under any name
// there, so New script opens an unsaved script as it does where the browser has no saving.
test("New script: storage the browser blocks opens an unsaved script, as without browser saving", async () => {
  const f = fixture({ blocked: true });
  f.fail.at = "open";
  await f.run("newScript()");
  assert.deepEqual(f.notices, [], "no failed-open notice");
  assert.equal(f.loaded.length, 1, "a script opens");
  assert.equal(f.loaded[0][1].name, "untitled-script.md");
  assert.equal(f.loaded[0][1].fresh, true);
});

test("new script from words: a script the person opens during the wait stays open; the new one waits in the recent scripts (TOOLS-548)", async () => {
  const f = fixture();
  // The person asks for another script (Reopen) while the browser copy is being made.
  f.run(`var remembered = []; remember = async (handle) => { remembered.push(handle.name); };
    createBrowserScript = async (name) => { takeNumber(); return { handle: { name }, modified: 1 }; };`);
  const kept = await f.run("openScript({ markdown: '# From the canvas\\n' })");
  assert.deepEqual(f.loaded, [], "nothing replaced the person's script");
  assert.equal(f.run("remembered.join()"), "from-the-canvas.md");
  assert.match(kept.result, /not opened.*It is in their recent scripts\.$/);
  assert.equal(JSON.stringify(kept.kept), '{"name":"from-the-canvas.md","listed":true,"handle":{"name":"from-the-canvas.md"}}', "the link's own line names it");
  // The recent scripts are its only way back, so a failure there is named, not swallowed.
  f.run("remember = async () => { throw new Error('history refused'); };");
  assert.match((await f.run("openScript({ markdown: '# From the canvas\\n' })")).result, /not opened.*couldn't list it\.$/);
  assert.deepEqual(f.loaded, []);
  // Without a browser copy the words would only live in the tab: it is refused instead, and nothing opens.
  f.run("createBrowserScript = async () => { takeNumber(); throw new Error('no storage'); };");
  const refused = await f.run("openScript({ markdown: '# From the canvas\\n' })");
  assert.match(refused.error, /^Another script opened meanwhile/);
  assert.deepEqual(f.loaded, []);
  // With nothing opened meanwhile it opens as before.
  f.run("createBrowserScript = async (name) => ({ handle: { name }, modified: 1 });");
  assert.equal((await f.run("openScript({ markdown: '# From the canvas\\n' })")).error, undefined);
  assert.equal(f.loaded.length, 1);
});

test("B-roll names: storage the browser blocks stops neither a rename nor the agent's new script", async () => {
  const f = fixture({ blocked: true });
  f.fail.at = "open";
  await f.run("followTitle(state.handle)");
  assert.deepEqual(f.renamed.map((args) => args[1]), ["orphan.md"], "the script takes its title's name");
  assert.equal(f.state.name, "orphan.md");
  const answer = await f.run("openScript({ markdown: '# From the agent\\n' })");
  assert.equal(answer.error, undefined);
  assert.deepEqual(f.loaded.map((args) => args[1].name), ["from-the-agent.md"], "the agent's script opens under its own name");
});
