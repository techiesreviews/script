import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { functionSource } from "./helpers.mjs";
import { openReader } from "./unsaved-controls.mjs";
import { createDrafts } from "../public/drafts.js";
import { readUnsaved } from "../public/unsaved.js";

const name = "untitled-script.md";
const first = "b3210000-0000-4000-8000-000000000001";
const rev = i => first.slice(0, -1) + i;
const note = { id: "n", status: "answered", answer: { kind: "note", text: "Check this" } };
const data = text => ({ name, text, asks: [note], flags: { B1: true }, link: { name: "Shots", list: ["B1"] } });
const row = (copy, rev, parent, text = rev) => ({ copy, rev, parent, data: data(text) });
const family = (id = "one") => ({
  version: 2, family: id, count: 3, decision: null,
  rows: [row("main", "base", null), row("main", "a", "base"), row("other", "b", "base")],
});
const key = "pendingScript:v2:one";
const old = (id, r, parent) => ({ version: 1, name, id, rev: r, parent, text: "Same", asks: [] });
const v1 = id => "pendingScript:v1:" + id;
const draft = { text: "# Script\r\n\r\n🐝 e\u0301\n", asks: [note], at: 1, broll: { B1: true } };
const tab = "a123456789";

// Model a fresh connection for each read. A transaction sees one snapshot.
// Count forbidden operations even when the reader catches the exception.
function fixture(records = [], slots = []) {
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
          function request(value) {
            const req = {};
            count++;
            queueMicrotask(() => {
              if (indexedDB.fault === "stalled") return;
              if (indexedDB.fault === "early") return tx.oncomplete();
              req.result = value;
              req.onsuccess();
              if (--count === 0) {
                if (indexedDB.fault === "abort") tx.onabort(); else tx.oncomplete();
              }
            });
            return req;
          }
          const api = { getAllKeys: () => request([...snapshot.keys()]), get: k => request(snapshot.get(k)),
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

test("a later edit can erase v1 fork evidence. Never reuse the earlier choice or assume a winner", async () => {
  const a = old(first, rev(2), rev(3)), b = { ...old(rev(4), rev(4), rev(3)), forkOf: first };
  const f = fixture([[v1(first), a]]);
  const [picked] = (await f.scan()).items;
  f.rows.set(v1(b.id), b);
  assert.equal(await picked.read(), null);
  const later = { ...old(b.id, rev(6), rev(5)), asks: [note], broll: { shot: true } };
  f.rows.set(v1(b.id), later);
  assert.equal(await picked.read(), null);
  const restart = fixture([...f.rows]);
  const { items } = await restart.scan();
  assert.equal(items.length, 2);
  assert.ok(items.every(item => item.kind === "uncertain"));
  assert.deepEqual(await items[0].read(), a);
  assert.deepEqual(await items[1].read(), later);
  assert.equal(restart.calls.writes, 0);
});

test("both current copies survive two later edits per side and a cold read beside an unrelated namesake", async () => {
  const s = family(), other = family("two");
  const f = fixture([[key, s], ["pendingScript:v2:two", other]]);
  const original = await f.scan();
  assert.equal(original.items.length, 4);
  assert.equal(original.items[0].kind, "choice");
  s.rows.push(row("main", "a1", "a"), row("other", "b1", "b"),
    row("other", "b2", "b1", draft.text), row("main", "a2", "a1", draft.text));
  s.count = s.rows.length;
  s.rows.at(-1).data.asks = [];
  f.rows.set(key, s);
  assert.equal(await original.items[0].read(), null);
  assert.equal(await original.items[1].read(), null);
  assert.deepEqual(await original.items[2].read(), other.rows[1].data);
  const fresh = fixture([...f.rows]), { items } = await fresh.scan();
  assert.equal(items.length, 4);
  const picked = await items[1].read();
  assert.deepEqual(picked, s.rows[5].data);
  picked.asks.length = 0;
  assert.deepEqual(await items[0].read(), s.rows[6].data);
  assert.deepEqual(await items[1].read(), s.rows[5].data);
  assert.deepEqual(fresh.rows.get(key), s);
  assert.equal(fresh.calls.writes, 0);
});

test("changes on either side invalidate the preview, including unchanged revision ids", async () => {
  for (const i of [1, 2]) {
    const f = fixture([[key, family()]]);
    const [item] = (await f.scan()).items;
    f.rows.get(key).rows[i].data.link.list.push("Changed");
    assert.equal(await item.read(), null);
  }
  const f = fixture([[key, family()]]);
  const [item] = (await f.scan()).items;
  f.rows.delete(key);
  assert.equal(await item.read(), null);
});

test("the existing draft adapter, set-aside copies, an older key and notes without words stay separate", async () => {
  const f = fixture([], [["draft:" + name, draft], ["tabDraft:" + tab + "-1:" + name, { ...draft, text: null }]]);
  const store = { get: k => JSON.parse(f.local.get("script-editor:" + k) ?? "null"),
    set: (k, v) => f.local.set("script-editor:" + k, JSON.stringify(v)) };
  assert.ok(createDrafts({ store, tab }).keep(name, draft, null));
  const { items } = await f.scan();
  assert.equal(items.length, 3);
  assert.ok(items.every(i => i.kind === "uncertain"));
  assert.deepEqual(await items[1].read(), { ...draft, text: null });
  assert.deepEqual(await items[2].read(), draft);
  store.set("tabDraft:" + tab + ":" + name, { ...draft, text: "Later" });
  assert.equal(await items[2].read(), null);
  assert.equal(f.calls.writes, 0);
});

test("partial families, stale decisions and reused revisions cannot become a single apparently safe copy", async () => {
  for (const damage of [
    s => s.rows.pop(), s => s.rows[1].parent = "missing", s => s.rows[2].rev = "a",
    s => s.rows[2].copy = "main", s => s.family = "different", s => s.rows[1].data.asks = [null],
    s => s.rows[1].data.flags.B1 = false, s => s.rows[1].data.link.list.push(null),
    s => s.rows[1].data.link.handle = new Map(), s => s.rows[0].data.text = null,
    s => s.decision = { family: "one", heads: [["main", "a"]], pick: "main" },
    s => s.decision = { family: "one", heads: [["other", "stale"], ["main", "a"]], pick: "main" },
  ]) {
    const s = family();
    damage(s);
    const result = await fixture([[key, s]]).scan();
    assert.equal(result.invalid, 1);
    assert.deepEqual(result.items, []);
  }
});

test("a valid earlier decision never suppresses a competing copy or chooses it for the person", async () => {
  const s = family();
  s.decision = { family: "one", heads: [["other", "b"], ["main", "a"]], pick: "main" };
  const { items } = await fixture([[key, s]]).scan();
  assert.equal(items.length, 2);
  assert.deepEqual(await items[1].read(), s.rows[2].data);
});

test("corrupt and unknown slots are counted beside intact ones, never promoted, merged or rewritten", async () => {
  const f = fixture([[key, family()], ["pendingScript:v3:x", { version: 3 }],
    [v1(first), old(rev(8), rev(2), null)], ["broll:" + name, { name: "Other" }]],
    [["draft:" + name, draft], ["tabDraft:" + tab + ":bad.md", { text: "partial" }]]);
  f.local.set("script-editor:draft:broken.md", "{");
  const { invalid, unsupported, items } = await f.scan();
  assert.equal(invalid, 3);
  assert.equal(unsupported, 1);
  assert.equal(items.length, 3);
  assert.deepEqual(await items.at(-1).read(), draft);
  assert.equal(f.calls.writes, 0);
});

test("deleted, moved, external, restored and active records are never offered by name", async () => {
  const f = fixture([["deletedScript:x", { name }], ["pendingRestore:part.md", "x"]],
    [["draft:" + name, draft], ["movedCopies", ["gone.md"]], ["draft:gone.md", draft],
      ["draft:file:abc", draft], ["draft:part.md", draft], ["draft:demo-good-script.md", draft],
      ["draft:helper:abc", draft], ["draft:x-restored-" + first.replaceAll("-", "") + ".md", draft],
      ["tabDraft:" + tab + "-1:s.md", draft], ["tabDraft:b123456789:t.md", draft]]);
  f.env.locks.query = async () => ({ held: [{ name: "script-editor:file-in-use:tab:" + tab }],
    pending: [{ name: "script-editor:file-in-use:tab:b123456789" }] });
  const result = await f.scan();
  assert.equal(result.active, 2);
  assert.deepEqual(result.items, []);
});

for (const fault of ["blocked", "upgrade", "abort", "early", "stalled", "newer"]) {
  test("no partial results on " + fault, async () => {
    const f = fixture([[key, family()]], [["draft:" + name, draft]]);
    f.env.indexedDB.fault = fault;
    const result = await readUnsaved(f.env, 25);
    assert.equal(result.unavailable, true);
    assert.deepEqual(result.items, []);
    if (fault === "blocked") f.env.indexedDB.late();
    if (fault === "upgrade") assert.equal(f.calls.aborted, 1);
    else assert.equal(f.calls.closed, 1);
    assert.equal(f.calls.writes, 0);
  });
}

test("a legacy buffer and its pending row stay separate, including the early bundled B-roll format", async () => {
  const bundle = { link: "Synthetic shots", list: ["B1"], flags: ["Check"] };
  const saved = { ...old(first, rev(2), null), broll: bundle };
  const edit = { ...saved, text: draft.text, at: 1 };
  const f = fixture([[v1(first), saved]], [["tabDraft:" + tab + ":" + v1(first), edit]]);
  const { items } = await f.scan();
  assert.equal(items.length, 2);
  assert.deepEqual(await items[0].read(), saved);
  assert.deepEqual(await items[1].read(), edit);
  assert.equal(f.calls.writes, 0);
});

test("a missing database stays absent and a missing script does not erase its local note", async () => {
  const f = fixture([], [["draft:" + name, { ...draft, text: null }]]);
  f.env.indexedDB.databases = async () => [];
  const { items } = await f.scan();
  assert.deepEqual(await items[0].read(), { ...draft, text: null });
  assert.equal(f.calls.opens, 0);
});

test("a record with conflicting identity, non-JSON data or a missing field is never offered", async () => {
  for (const change of [
    r => { delete r.asks; }, r => r.parent = r.rev, r => r.forkOf = r.id,
    r => r.at = "not a time", r => r.link = { handle: {}, name: "Shots" },
    r => r.asks[0].answer.text = undefined, r => r.asks[0].answer.text = NaN,
    r => r.asks[0].extra = new Date(), r => r.asks[0].extra = r,
    r => r.asks[0].extra = [,"entry"], r => r.extra = true,
  ]) {
    const saved = { ...old(first, rev(2), null), asks: [structuredClone(note)] };
    change(saved);
    const f = fixture([[v1(first), saved]]);
    const result = await f.scan();
    assert.equal(result.invalid, 1);
    assert.deepEqual(result.items, []);
  }
});

test("an interrupted scan of local storage cannot present the wrong copy", async () => {
  const f = fixture([[key, family()]], [["draft:" + name, draft]]);
  const { localStorage } = f.env;
  const get = localStorage.getItem;
  localStorage.getItem = k => {
    const value = get(k);
    f.local.set(k, JSON.stringify({ ...draft, text: "Replaced" }));
    return value;
  };
  assert.equal((await f.scan()).unavailable, true);
});

test("a tab open during an upgrade stays out of the list until a fresh scan after closing", async () => {
  const f = fixture([], [["tabDraft:" + tab + ":" + name, draft]]);
  const before = await f.scan();
  f.env.locks.query = async () => ({ held: [{ name: "script-editor:file-in-use:tab:" + tab }], pending: [] });
  assert.equal(await before.items[0].read(), null);
  assert.equal((await f.scan()).active, 1);
  f.env.locks.query = async () => ({ held: [], pending: [] });
  assert.deepEqual(await (await f.scan()).items[0].read(), draft);
});

test("timeouts and denied storage never masquerade as an empty list", async () => {
  for (const deny of [
    f => { delete f.env.indexedDB.databases; }, f => { f.env.indexedDB.databases = () => new Promise(() => {}); },
    f => { f.env.locks.query = () => new Promise(() => {}); },
    f => { f.env.localStorage.getItem = () => { throw Error("blocked"); }; },
  ]) {
    const f = fixture([[key, family()]], [["tabDraft:" + tab + ":" + name, draft]]);
    deny(f);
    const result = await readUnsaved(f.env, 25);
    assert.equal(result.unavailable, true);
    assert.equal(f.calls.writes, 0);
  }
});

test("the list identifies related versions without grouping unrelated namesakes", async () => {
  const f = fixture([[key, family()], ["pendingScript:v2:two", family("two")]], [["draft:" + name, draft]]);
  const { items } = await f.scan();
  assert.deepEqual(items.map(i => i.group), [1, 1, 2, 2, undefined]);
  assert.ok(items.every(i => !Object.hasOwn(i, "data") && !Object.hasOwn(i, "text")));
});

test("an older copy sharing a reserved name is withheld with a count, never assigned to the deleted script", async () => {
  const f = fixture([["deletedScript:x", { name }], [key, family()]], [["draft:" + name, draft]]);
  const result = await f.scan();
  assert.equal(result.withheld, 1);
  assert.equal(result.items.length, 2);
  assert.deepEqual(await result.items[0].read(), family().rows[1].data);
  assert.equal(f.local.size, 1);
});

test("every additional branch must still be present when choosing, even with an earlier decision", async () => {
  const s = family();
  s.decision = { family: "one", heads: [["main", "a"], ["other", "b"]], pick: "main" };
  const f = fixture([[key, s]]);
  const [picked] = (await f.scan()).items;
  s.rows.push(row("third", "c", "base"));
  s.count++;
  s.decision = null;
  f.rows.set(key, s);
  assert.equal(await picked.read(), null);
  const restarted = fixture([...f.rows]);
  const { items } = await restarted.scan();
  assert.equal(items.length, 3);
  assert.deepEqual(await items[2].read(), s.rows.at(-1).data);
});

test("a draft with an unsupported link, cut-off history or repeated copy decision stays untouched", async () => {
  const broken = family();
  broken.decision = { family: "one", heads: [["main", "a"], ["main", "a"]], pick: "main" };
  const f = fixture([[v1(first), { ...old(first, rev(2), null), link: { name, handle: {} } }],
    [key, broken], ["pendingScript:v2:short", { ...family("short"), count: 4 }]]);
  const result = await f.scan();
  assert.equal(result.invalid, 3);
  assert.deepEqual(result.items, []);
  assert.equal(f.rows.size, 3);
});

test("opening the editor list leaves both pending copies intact for a fresh reader", async () => {
  const s = family();
  const a = row("main", "a2", "a", draft.text), b = row("other", "b2", "b", "Second\r\n");
  b.data.asks = [];
  b.data.flags = { B2: true };
  b.data.link = { name: "Other shots", list: ["B2"] };
  s.rows.push(b, a);
  s.count = s.rows.length;
  const stored = fixture([[key, s]]);
  const before = structuredClone(stored.rows);

  // Ask the editor for its regular list without opening the recovery page.
  // Whatever the menu shows, both copies must remain available.
  const read = async k => structuredClone(stored.rows.get(k));
  const write = async (k, value) => { stored.rows.set(k, structuredClone(value)); };
  const editor = vm.createContext({
    idbRead: read, idbGet: read, idbPut: write, idbSet: write, browserScripts: async () => [],
  });
  const list = ["storedRecent", "recentScripts"].map(functionSource).join("\n");
  await vm.runInContext(list + "\nrecentScripts()", editor);
  assert.deepEqual(stored.rows, before);

  for (const [index, expected] of [a.data, b.data].entries()) {
    const fresh = fixture([...stored.rows]);
    const page = await openReader(fresh.scan);
    assert.equal(page.buttons().length, 2);
    assert.ok(page.preview.hidden);
    await page.buttons()[index].click();
    assert.equal(page.words.textContent, expected.text);
    await page.markdown.click();
    await page.details.click();
    assert.deepEqual(page.downloads.map(d => d.filename), ["md", "json"].map(ext => "script-copy-" + (index + 1) + "." + ext));
    const [words, details] = page.downloads;
    assert.ok(Buffer.from(await words.blob.arrayBuffer()).equals(Buffer.from(expected.text)));
    assert.ok(Buffer.from(await details.blob.arrayBuffer()).equals(Buffer.from(JSON.stringify(expected))));
    assert.deepEqual(fresh.rows, before);
    assert.equal(fresh.calls.writes, 0);
    assert.equal(fresh.calls.opens, fresh.calls.closed);
  }
});

test("editing only the other copy blocks the old download until a fresh choice", async () => {
  for (const format of ["markdown", "details"]) {
    const f = fixture([[key, family()]]);
    const page = await openReader(f.scan);
    await page.buttons()[0].click();
    const s = f.rows.get(key);
    s.rows.push(row("other", "b2", "b", "Other tab edited"));
    s.count++;
    const before = structuredClone(f.rows);
    await page[format].click();
    assert.equal(page.downloads.length, 0);
    assert.ok(page.preview.hidden);
    await page.refresh.click();
    assert.equal(page.buttons().length, 2);
    assert.equal(page.downloads.length, 0);
    await page.buttons()[1].click();
    await page.markdown.click();
    assert.equal(await page.downloads[0].blob.text(), "Other tab edited");
    assert.deepEqual(f.rows, before);
    assert.equal(f.calls.writes, 0);
  }
});
