import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { functionSource } from "./helpers.mjs";
import { fixture, openReader } from "./unsaved-controls.mjs";
import { createDrafts } from "../public/drafts.js";
import { fileKey } from "../public/script-keys.js";
import { helperKeyOf } from "../public/studio-helper.js";
import { readUnsaved } from "../public/unsaved.js";
import { restoredKey } from "../public/restored-key.js";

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
// A Deleted scripts record as Delete writes it. Tests that join or hide copies start from a whole one.
const deletedRecord = (id, title, local, extra) => ["deletedScript:" + id,
  { id, name: title, date: 1, history: { name: title, browser: true, at: 1 }, local, link: undefined, list: undefined, ...extra }];

test("an unsaved new script shows its familiar name without the temporary key", async () => {
  const saved = fixture([], [["tabDraft:" + tab + ":new:abcdefghijklmnopqrst:" + name, draft]]);
  const [copy] = (await saved.scan()).items;
  assert.equal(copy.name, name);
  assert.deepEqual(await copy.read(), draft);
});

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
  assert.equal(invalid, 2);
  assert.equal(unsupported, 1);
  assert.equal(items.length, 4);
  assert.deepEqual(await items[2].read(), draft);
  assert.deepEqual(await items[3].read(), { text: "partial" }); // its words can be read, so they are shown
  assert.equal(f.calls.writes, 0);
});

// Every script key the editor makes, written by its own draft code in a tab that has since closed.
const restoredId = "b321000000004000800000000000000a";
const keptUnder = [
  ["a script in the browser", "my.md", "my.md"],
  ["a file on the computer", fileKey("abc123"), "Talk.md"],
  ["a file no longer on the list", fileKey("gone"), "File on this computer"],
  ["a Studio script", helperKeyOf({ videoId: "video-7" }), "Studio script video-7"],
  ["the edited demo", "demo-good-script.md", "demo-good-script.md"],
  ["a restored script", "my-restored-" + restoredId + ".md", "my.md"],
  ["a kind of key this page has never seen", "cloud:77", "cloud:77"],
];
const fileIds = ["fileIds", [{ id: "abc123", handle: { name: "Talk.md" } }]];
for (const [what, scriptKey, shown] of keptUnder) {
  test("unsaved words are listed and readable: " + what, async () => {
    const f = fixture([fileIds]);
    const store = { get: k => JSON.parse(f.local.get("script-editor:" + k) ?? "null"),
      set: (k, v) => { f.local.set("script-editor:" + k, JSON.stringify(v)); } };
    assert.ok(createDrafts({ store, tab }).keep(scriptKey, draft, null));
    assert.ok(createDrafts({ store }).keep(scriptKey, { ...draft, text: "Older" }, null));
    const { items, ...counts } = await f.scan();
    assert.deepEqual(items.map(i => i.name), [shown, shown]);
    assert.deepEqual(await items[0].read(), draft);
    assert.deepEqual(await items[1].read(), { ...draft, text: "Older" });
    assert.deepEqual(counts, { active: 0, invalid: 0, unsupported: 0 });
    assert.equal(f.calls.writes, 0);
  });
}

test("copies made by a restore and copies kept with a deleted script are readable until the restore is complete", async () => {
  const record = { id: first, name: "talk.md", date: 1, history: { name: "talk.md", browser: true }, link: { handle: {} },
    local: [["draft:", JSON.stringify(draft)], ["tabDraft:" + tab + ":", JSON.stringify({ ...draft, text: "Second" })], ["brollList:", "\"shots\""]] };
  const slot = "tabDraft:restore" + first.replaceAll("-", "") + "-0:talk-restored-" + restoredId + ".md";
  const f = fixture([["deletedScript:" + first, record]], [[slot, draft]]);
  let { items } = await f.scan();
  assert.deepEqual(items.map(i => [i.name, i.kind]), [["talk.md", "uncertain"], ["talk.md", "deleted"]]);
  assert.deepEqual(await items[1].read(), { ...draft, text: "Second" }); // the first is the same draft as the restored one
  const [, before] = items;
  Object.assign(f.rows.get("deletedScript:" + first), { restoring: false, restoredAs: "talk-restored-" + restoredId + ".md" });
  assert.equal(await before.read(), null);
  ({ items } = await f.scan());
  assert.equal(items.length, 1);
  assert.deepEqual(await items[0].read(), draft);
});

test("a deleted script still on its way out shows each of its copies once, and an open tab keeps its own", async () => {
  const raw = JSON.stringify(draft);
  const f = fixture([deletedRecord(first, name, [["draft:", raw], ["tabDraft:" + tab + ":", raw]])], [["draft:" + name, draft], ["tabDraft:" + tab + ":" + name, draft]]);
  f.env.locks.query = async () => ({ held: [{ name: "script-editor:file-in-use:tab:" + tab }], pending: [] });
  let result = await f.scan();
  assert.equal(result.items.length, 1);
  assert.equal(result.active, 1, "one open draft is counted once");
  // The tab went on with other words, or took its copy away: nothing but the record holds these.
  for (const change of [() => f.local.set("script-editor:tabDraft:" + tab + ":" + name, JSON.stringify({ ...draft, text: "Later" })),
    () => f.local.delete("script-editor:tabDraft:" + tab + ":" + name)]) {
    change();
    result = await f.scan();
    assert.deepEqual(result.items.map(i => i.kind), ["shared", "deleted"]);
    assert.deepEqual(await result.items[1].read(), draft);
  }
});

test("a deleted script's draft and a later draft under the same name are both shown when their words differ", async () => {
  const later = { ...draft, text: "Later" };
  const f = fixture([["deletedScript:x", { name, local: [["draft:", JSON.stringify(draft)]] }]], [["draft:" + name, later]]);
  const { items } = await f.scan();
  assert.deepEqual(items.map(i => i.kind), ["shared", "deleted"]);
  assert.deepEqual(await items[0].read(), later);
  assert.deepEqual(await items[1].read(), draft);
});

test("a record whose key is not text is counted and hides nothing", async () => {
  const f = fixture([[["pendingScript:x"], draft], [7, draft]], [["draft:my.md", draft]]);
  const result = await f.scan();
  assert.equal(result.items?.length, 1);
  assert.equal(result.unsupported, 2);
});

test("copies of open tabs are counted, never offered", async () => {
  const f = fixture([], [["tabDraft:" + tab + "-1:s.md", draft], ["tabDraft:b123456789:t.md", draft]]);
  f.env.locks.query = async () => ({ held: [{ name: "script-editor:file-in-use:tab:" + tab }],
    pending: [{ name: "script-editor:file-in-use:tab:b123456789" }] });
  const result = await f.scan();
  assert.equal(result.active, 2);
  assert.deepEqual(result.items, []);
});

// Every place in the editor's code that stores something, with an example of what it writes. A new place fails this
// test until it is listed here and the page either shows its words or knows that it holds none.
const text = { words: true };
const STORED = {
  "app.js store.set(\"agent\"": ["agent"],
  "app.js store.set(\"boldStyle\"": ["boldStyle"],
  "app.js store.set(\"me\"": ["me"],
  "app.js store.set(\"pairedBefore\"": ["pairedBefore"],
  "app.js store.set(\"view\"": ["view"],
  "app.js store.set(\"voiceGuide\"": ["voiceGuide"],
  "app.js store.set(ASK_HISTORY": ["askHistory"],
  "app.js localStorage.setItem(LS + k": [], // store and localRaw themselves
  "app.js writtenStore(() => localStorage, `${LS}helperWrote:`": ["helperWrote:helper:v:script"],
  "app.js writtenStore(() => localStorage, `${LS}prompterMissed:`": ["prompterMissed:helper:v:script"],
  "studio-helper.js storage().setItem(prefix + key": [],
  "studio-helper.js writtenStore(storage, prefix = \"\"": [],
  "app.js idbPut(listKey(name)": [, "brollList:my.md"],
  "app.js idbPutAll([[brollKey(name), link ?? null], [listKey(name), list ?? null]]": [, "broll:my.md"],
  "app.js idbSet(\"recent\"": [, "recent"],
  "broll-app.js idbPut(listKey(name)": [, "brollList:my.md"],
  "deleted-scripts.js idb.editRecent(rows": [, "recent"],
  "deleted-scripts.js idb.put(pending(name)": [, "pendingRestore:my.md"],
  "deleted-scripts.js idb.put(record(id)": [, "deletedScript:x", text],
  "deleted-scripts.js idb.put(record(item.id)": [, "deletedScript:x", text],
  "deleted-scripts.js local.write(\"restoredTitle:\" + name": ["restoredTitle:my.md"],
  "deleted-scripts.js local.write(key": ["tabDraft:restore" + restoredId + "-0:my.md", , text],
  "drafts.js store.set(copy.id": ["draft:my.md", , text],
  "drafts.js store.set(id": ["draft:my.md", , text],
  "drafts.js store.set(mine(key)": ["tabDraft:" + tab + ":my.md", , text],
  "drafts.js store.set(place": ["tabDraft:" + tab + ":my.md", , text],
  "drafts.js store.set(tabKey(besides.get(by), key)": ["tabDraft:" + tab + "-1:my.md", , text],
  "drafts.js store.set(there": ["tabDraft:" + tab + ":my.md", , text],
  "handle-store.js s.put(change(rows)": [, "recent"],
  "handle-store.js s.put(v": [],
  "handle-store.js s.put(value": [],
  "saving.js store.set(KEY": ["movedCopies"],
  "saving.js store.set(PRINTS": ["movedCopyPrints"],
  "script-keys.js idb.fill(key.link(p.k)": [, "broll:file:a"],
  "script-keys.js idb.fill(key.list(p.k)": [, "brollList:file:a"],
  "script-keys.js idb.put(key.link(name)": [, "broll:my.md"],
  "script-keys.js idb.put(key.list(name)": [, "brollList:my.md"],
  "script-keys.js local.write(key.draft(plan.draft)": ["draft:file:a", , text],
  "script-keys.js local.write(t.to": ["tabDraft:" + tab + ":file:a", , text],
  "script-keys.js store.put(IDS_KEY": [, "fileIds"],
  "script-keys.js store.put(MIGRATED_KEY": [, "fileIdsSince"],
};
function storingPlaces() {
  const folder = new URL("../public/", import.meta.url), found = new Set();
  const call = /(?:\b(?:store|local|localRaw|idb|localStorage|sessionStorage)\.(?:set|write|put|putAll|fill|setItem|editRecent)|storage\(\)\.setItem|\bidb(?:Put|PutAll|Set|Fill)|\bs\.put|\bkeepDeleted|\bwrittenStore)\(/g;
  for (const file of readdirSync(folder, { recursive: true })) {
    if (!file.endsWith(".js") || file === "zip.js") continue; // zip.js: `local` is a part of a zip file
    const code = readFileSync(new URL(file, folder), "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    for (const m of code.matchAll(call)) {
      let end = m.index + m[0].length, depth = 0;
      const stop = m[0].startsWith("writtenStore") ? /\)/ : /[,)]/;
      for (; depth || !stop.test(code[end]); end++) depth += /[([{]/.test(code[end]) ? 1 : /[)\]}]/.test(code[end]) ? -1 : 0;
      found.add(file + " " + code.slice(m.index, end).replace(/(editRecent\(rows)[^]*/, "$1"));
    }
  }
  return [...found].sort();
}
test("the page knows every kind of thing the editor's own code stores", async () => {
  assert.deepEqual(storingPlaces(), Object.keys(STORED).sort());
  for (const [place, [slot, row, holds]] of Object.entries(STORED)) {
    const value = row?.startsWith("deletedScript:") ? { name, local: [["draft:", JSON.stringify(draft)]] } : slot && !holds ? [] : draft;
    const result = await fixture(row ? [[row, value]] : [], slot ? [[slot, value]] : []).scan();
    assert.equal(result.unsupported, 0, place);
    assert.equal(result.items.length, holds ? 1 : 0, place);
    if (holds) assert.deepEqual(await result.items[0].read(), draft, place);
  }
});

test("Unsaved changes lists a draft and ignores the old blank-check marker", async () => {
  const f = fixture([["blank-check", true]], [["draft:" + name, draft]]);
  const result = await f.scan();
  assert.equal(result.unsupported, 0);
  assert.deepEqual(result.items.map(item => item.name), [name]);
  assert.deepEqual(await result.items[0].read(), draft);
  assert.equal((await openReader(f.scan)).buttons().length, 1);
  assert.equal(f.calls.writes, 0);
});

test("a kind of record this version does not know is counted, so the page is never called empty", async () => {
  const f = fixture([["cloudDraft:9", draft], ["pendingScript:v3:x", { version: 3 }], ["my.md", draft]], [["roomDraft:abc:my.md", draft]]);
  const result = await f.scan();
  assert.deepEqual(result.items, []);
  assert.equal(result.unsupported, 4);
  assert.equal("unknown" in result, false);
  const page = await openReader(f.scan);
  assert.equal(page.status.textContent, "Unsupported format (4)");
});

test("one damaged record leaves every healthy copy readable", async () => {
  for (const damage of [
    f => f.rows.set("deletedScript:y", {}), f => f.rows.set("deletedScript:y", { name, local: "?" }),
    f => f.rows.set("deletedScript:y", { name, local: [["draft:", "{"]] }),
    f => f.local.set("script-editor:movedCopies", "{"), f => f.local.set("script-editor:movedCopies", "[\"\"]"),
    f => f.local.set("script-editor:draft:b.md", "{"), f => f.rows.set("fileIds", "?"),
    f => { f.rows.set("deletedScript:y", { name }); f.env.indexedDB.damaged = "deletedScript:y"; },
    f => { f.rows.set("pendingScript:v2:two", family("two")); f.env.indexedDB.damaged = "pendingScript:v2:two"; },
  ]) {
    const f = fixture([[key, family()]], [["draft:my.md", draft]]);
    damage(f);
    const result = await f.scan();
    assert.equal(result.unavailable, undefined, damage);
    assert.equal(result.items.length, 3, damage);
    assert.equal(result.invalid, f.rows.has("fileIds") ? 0 : 1, damage);
    assert.deepEqual(await result.items[2].read(), draft);
  }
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
    r => r.parent = [r.rev], r => r.parent = [rev(9)], r => r.id = [r.id], r => r.rev = [r.rev],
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

test("a copy whose name a deleted or moved script also used can be opened, and says so", async () => {
  const f = fixture([["deletedScript:x", { name }], ["pendingRestore:part.md", "x"], [key, family()]],
    [["draft:" + name, draft], ["movedCopies", ["gone.md"]], ["draft:gone.md", draft], ["draft:part.md", draft]]);
  const { items } = await f.scan();
  assert.deepEqual(items.map(i => i.kind), ["choice", "choice", "shared", "shared", "uncertain"]);
  assert.deepEqual(await items[2].read(), draft);
  const page = await openReader(f.scan);
  assert.match(page.buttons()[2].children[1].textContent, /Name also used by a moved or deleted script/);
  f.rows.delete("deletedScript:x");
  assert.equal(await items[2].read(), null);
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
    assert.deepEqual(page.downloads.map(d => d.filename), ["md", "json"].map(ext => "untitled-script (copy " + (index + 1) + ")." + ext));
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

// A record whose list of drafts is damaged can hold one storage key twice.
const twice = (...texts) => ["deletedScript:" + first, { name, local: texts.map(text => ["draft:", JSON.stringify({ ...draft, text })]) }];

test("two drafts under one storage key in a damaged Deleted scripts record each open and download their own words", async () => {
  const f = fixture([twice("First", "Second", "Second")]);
  const page = await openReader(f.scan);
  // A list that holds one key twice is damaged, so not even its two equal copies become one.
  assert.equal(page.buttons().length, 3);
  for (const [index, text] of ["First", "Second", "Second"].entries()) {
    await page.buttons()[index].click();
    assert.equal(page.words.textContent, text);
    await page.markdown.click();
    await page.details.click();
    const [md, json] = page.downloads.splice(0);
    assert.equal(await md.blob.text(), text);
    assert.equal(JSON.parse(await json.blob.text()).text, text);
    await page.back.click();
  }
});

test("a change to either of two drafts under one storage key blocks an earlier choice of both", async () => {
  for (const texts of [["Second", "First"], ["Second"], ["First"], ["First", "Changed"], ["New", "First", "Second"]]) {
    const f = fixture([twice("First", "Second")]);
    const { items } = await f.scan();
    f.rows.set(...twice(...texts));
    for (const item of items) assert.equal(await item.read(), null, texts.join());
  }
});

test("a shot with any name can have a Check flag, and a B-roll link with a file handle is still refused", async () => {
  const flags = { handle: true, link: true, list: true, flags: true, version: true, constructor: true };
  const saved = { ...old(first, rev(2), null), broll: flags }, s = family();
  for (const r of s.rows) r.data.flags = flags;
  const f = fixture([[key, s], [v1(first), saved], ["deletedScript:x", { name, local: [["draft:", JSON.stringify({ ...draft, broll: flags })]] }]],
    [["draft:my.md", { ...draft, broll: flags }]]);
  const result = await f.scan();
  assert.equal(result.invalid, 0);
  const read = [];
  for (const item of result.items) read.push(await item.read());
  assert.deepEqual(read.map(d => d.flags ?? d.broll), Array(5).fill(flags));
  for (const link of [{ name: "Shots", handle: {} }, { none: true, handle: null }]) {
    assert.equal((await fixture([[v1(first), { ...saved, link }]]).scan()).invalid, 1);
  }
});

const again = "b3210000-0000-4000-8000-00000000000b";
const restoredSlot = (id, talk) => restoredKey(id, 0, talk);
test("one draft that went through Delete and Restore more than once is shown once, and other words stay", async () => {
  const raw = JSON.stringify(draft), [a, b] = ["a", "b"].map(end => "talk-restored-" + restoredId.slice(0, -1) + end + ".md");
  const one = (extra) => deletedRecord(first, "talk.md", [["draft:", raw]], extra);
  const two = deletedRecord(again, "talk.md", [[restoredSlot(first, ""), raw]], { history: { name: a, browser: true } });
  const same = deletedRecord(again, "talk.md", [["draft:", raw]]);
  for (const [what, records, slots] of [
    ["the second Restore stopped", [one({ restoring: false, restoredAs: a }), two], [restoredSlot(again, b)]],
    ["the first record is gone", [two], [restoredSlot(again, b)]],
    ["both Restores stopped before their last step", [one(), two], [restoredSlot(again, b)]],
    ["the second Delete stopped too", [one(), two], [restoredSlot(first, a), restoredSlot(again, b)]],
    ["a first Delete stopped, a second one was restored", [one(), same], ["draft:talk.md", restoredSlot(again, b)]],
    ["the same, with the records the other way round", [one(), same], ["draft:talk.md", restoredSlot(first, b)]],
  ]) {
    assert.equal((await fixture(records, slots.map(slot => [slot, draft])).scan()).items.length, 1, what);
    const { items } = await fixture(records, slots.map((slot, i) => [slot, i ? draft : { ...draft, text: "Later" }])).scan();
    const words = [];
    for (const item of items) words.push((await item.read()).text);
    assert.deepEqual(words.sort(), [draft.text, "Later"], what);
  }
});

test("the same words in unrelated scripts stay separate copies", async () => {
  const f = fixture([["deletedScript:" + first, { name: "talk.md", local: [["draft:", JSON.stringify(draft)]] }]],
    [["draft:other.md", draft], [restoredSlot(again, "third.md"), draft]]);
  assert.equal((await f.scan()).items.length, 3);
});

test("no damaged key in a Deleted scripts record makes one copy of two unrelated scripts", async () => {
  const raw = JSON.stringify(draft), hex = first.replaceAll("-", ""), real = restoredKey(first, 0, "");
  const damaged = ["-00:", "-000:", "-01:", "-99999999999999999999:", "-1e0:", "-+0:", "-0.0:", "- 0:", "-\u0660:", "-bad:", "-:", ":", "-0", "-0:more", "-0:more:", "-0x:", "-0-1:"]
    .map(end => "tabDraft:restore" + hex + end);
  // And many more: the real key with up to three characters changed, added or taken out, the same ones on every run.
  let step = 7;
  const next = n => (step = (step * 48271) % 2147483647) % n;
  const letters = "0123456789abcdefgABCDEF-:_. \n\u0000\u0660é";
  while (damaged.length < 3000) {
    let key = real;
    // Half of them at the number, where a wrong key looks most like a real one.
    for (let n = 1 + next(3); n; n--) {
      const at = next(2) ? real.length - next(4) : next(key.length + 1), kind = next(3);
      key = key.slice(0, at) + (kind === 2 ? "" : letters[next(letters.length)]) + key.slice(at + (kind === 0 ? 0 : 1));
    }
    if (key !== real && key.trim()) damaged.push(key);
  }
  const slots = [[restoredKey(first, 0, "one.md"), draft], [restoredKey(again, 0, "two.md"), draft]];
  for (const key of damaged) {
    const { items } = await fixture([["deletedScript:" + again, { name: "other.md", local: [[key, raw]] }]], slots).scan();
    assert.deepEqual(items.map(i => i.name).slice(0, 2), ["one.md", "two.md"], JSON.stringify(key));
  }
});

test("a key that only looks whole, or a list that is damaged, joins nothing: every copy stays readable", async () => {
  const raw = JSON.stringify(draft), hex = first.replaceAll("-", ""), names = s => s.items.map(i => i.name).sort().join();
  const readable = async (f, expected, what) => {
    const found = await f.scan();
    assert.equal(names(found), expected, what);
    for (const item of found.items) assert.deepEqual(await item.read(), draft, what);
  };
  // The prefix takes the first letters of the script's name, which then reads as another script's key.
  for (const start of ["draft:", "tabDraft:abcdefghij:", "tabDraft:abcdefghij-1:", restoredKey(first, 0, "")]) {
    await readable(fixture([["deletedScript:" + again, { name: "ther.md", local: [[start + "o", raw]] }]],
      [[start + "other.md", draft], [restoredKey(again, 0, "back.md"), draft]]), "back.md,other.md,ther.md", start);
  }
  // Numbers and ids Restore can't write: a list has at most 4294967295 drafts, and an id is a random one.
  for (const start of [restoredKey(first, 4294967295, ""), restoredKey(first, Number.MAX_SAFE_INTEGER, ""), "tabDraft:restore" + hex.replace("4000", "1000") + "-0:"]) {
    await readable(fixture([], [[start + "one.md", draft], [start + "two.md", draft]]), "one.md,two.md", start);
  }
  // A tab number past what can be counted was never written by the editor.
  const tab = "tabDraft:abcdefghij-9007199254740993:";
  await readable(fixture([["deletedScript:" + again, { name: "talk.md", local: [[tab, raw]] }]],
    [[tab + "talk.md", draft], [restoredKey(again, 0, "back.md"), draft]]), "back.md,talk.md,talk.md", "tab number");
  // After a damaged entry the numbers Restore would give are not known.
  await readable(fixture([["deletedScript:" + again, { name: "talk.md", local: [["", "lost"], ["draft:", raw]] }]],
    [[restoredKey(again, 0, "back.md"), draft]]), "back.md,talk.md", "damaged list");
});

test("a record whose id lost its dashes keeps its copies apart from the real one's", async () => {
  const raw = JSON.stringify(draft);
  const { items } = await fixture([["deletedScript:" + first, { name: "one.md", local: [["draft:", raw]] }],
    ["deletedScript:" + first.replaceAll("-", ""), { name: "two.md", local: [["draft:", raw]] }]]).scan();
  assert.deepEqual(items.map(i => i.name), ["one.md", "two.md"]);
});

const titled = end => "talk-restored-" + restoredId.slice(0, -1) + end + ".md";
// Every value a field can be damaged to, and the field gone.
const wrong = [undefined, null, true, false, 0, -1, 1.5, NaN, Infinity, 1n, "", " ", "x", "other.md", [], {}, [[]], new Date(0), first, again];
// Each path in a record, down to every part of its history and of each draft's entry.
function* paths(v, at = []) {
  if (at.length) yield at;
  if (v !== null && typeof v === "object") for (const k of Object.keys(v)) yield* paths(v[k], [...at, k]);
}
function* damages(value) {
  for (const path of paths(value)) for (const bad of [...wrong, "gone"]) {
    const copy = structuredClone(value), last = path.at(-1);
    let parent = copy;
    for (const k of path.slice(0, -1)) parent = parent[k];
    if (Object.is(parent[last], bad)) continue;
    if (bad === "gone") delete parent[last]; else parent[last] = structuredClone(bad);
    yield [path.join(".") + " = " + String(typeof bad === "object" ? JSON.stringify(bad) : bad), copy, path];
  }
  for (const extra of ["version", "restoredas", "other"]) yield ["extra " + extra, { ...structuredClone(value), [extra]: true }, [extra]];
}

test("no damage to any one field of a Deleted scripts record makes a draft disappear", async () => {
  // Three scripts with the very same words, so that any wrong join hides one of them.
  const raw = JSON.stringify(draft), more = JSON.stringify({ ...draft, text: "More" });
  const others = [["draft:other.md", draft], [restoredSlot(first, titled("c")), draft], ["draft:x", draft]];
  const base = { id: again, name: "talk.md", date: 1, since: 2, history: { name: "talk.md", browser: true, at: 1 },
    link: { name: "Shots" }, list: ["B1"], restoring: true, local: [["draft:", raw], ["tabDraft:" + tab + ":", more]] };
  const texts = async f => {
    const got = [];
    for (const item of (await f.scan()).items) got.push([item.name, (await item.read())?.text]);
    return got;
  };
  let count = 0;
  for (const [what, record, path] of damages(base)) {
    // The words themselves are gone when their own entry is.
    const lost = path[0] === "local" && (path.length === 1 || path.length === 2 || path[2] === "1");
    const got = await texts(fixture([["deletedScript:" + again, record]], others));
    for (const [slot] of others) {
      const shown = slot.startsWith("draft:") ? slot.slice(6) : "talk.md";
      assert.ok(got.some(([n, t]) => n === shown && t === draft.text), what + ": " + slot);
    }
    if (!lost) {
      assert.equal(got.filter(([, t]) => t === draft.text).length, 4, what + ": the record's own copy");
      assert.ok(got.some(([, t]) => t === "More"), what + ": its second draft");
    } else if (path[1] === "0") assert.ok(got.some(([, t]) => t === "More"), what + ": the entry beside it");
    count++;
  }
  assert.ok(count > 250, count);
});

test("only a whole record that says where its script went back to stands in for its drafts", async () => {
  const raw = JSON.stringify(draft);
  const done = { id: again, name: "talk.md", date: 1, since: 2, history: { name: "talk.md", browser: true, at: 1 },
    link: { name: "Shots" }, list: ["B1"], restoring: false, restoredAs: titled("a"), local: [["draft:", raw]] };
  const shown = async record => (await fixture([["deletedScript:" + again, record]]).scan()).items.length;
  assert.equal(await shown(done), 0);
  // These say nothing about the draft or about the Restore, so a value of another kind there raises no doubt.
  const free = /^(?:link|list|history\.at)(?:\.|$)|^(?:since) = (?:undefined|gone)|^date = null|^history = undefined|^history = gone/;
  for (const [what, record, path] of damages(done)) {
    if (path[0] === "local" && (path.length < 3 || path[2] === "1")) continue; // no words left
    if (free.test(what) || free.test(path.join("."))) continue;
    assert.equal(await shown(record), 1, what);
  }
  for (const restoredAs of ["talk.md", "other-restored-" + restoredId + ".md", titled("a") + ".txt", titled("a").toUpperCase(), titled("a").replace("4000", "1000"), " " + titled("a")]) {
    assert.equal(await shown({ ...done, restoredAs }), 1, restoredAs);
  }
});

test("a draft with a damaged key or damaged details still shows its words", async () => {
  for (const [slot, value] of [
    ["tabDraft:" + tab + ":a.md", { text: "Words" }], ["draft:a.md", { ...draft, text: "Words", at: "x" }],
    ["draft:a.md", { ...draft, text: "Words", asks: "x" }], ["draft:a.md", { ...draft, text: "Words", asks: [null, { answer: 1 }] }],
    ["draft:a.md", { ...draft, text: "Words", broll: 1, other: true }], ["draft:a.md", { ...draft, text: "Words", version: 9 }],
    ["tabDraft:" + tab + "-bad:a.md", { ...draft, text: "Words" }], ["tabDraft:?:a.md", { ...draft, text: "Words" }],
    ["tabDraft:a.md", { ...draft, text: "Words" }], ["draft:", { ...draft, text: "Words" }],
  ]) {
    const f = fixture([], [[slot, value]]);
    // The first part of a damaged key can look like an open tab.
    if (!slot.startsWith("tabDraft:" + tab + ":")) f.env.locks.query = async () => ({ held: [{ name: "script-editor:file-in-use:tab:" + tab }], pending: [] });
    const page = await openReader(f.scan);
    assert.equal(page.buttons().length, 1, slot);
    assert.doesNotMatch(page.buttons()[0].children[1].textContent, /Invalid/);
    await page.buttons()[0].click();
    assert.equal(page.words.textContent, "Words", slot);
  }
});

test("a draft with details nested too deep to compare shows its words and hides no other copy", async () => {
  const deep = "[".repeat(15000) + "]".repeat(15000), words = JSON.stringify("Words"), notes = JSON.stringify([note]);
  for (const [what, raw, text, noted] of [
    ["an extra field", `{"text":${words},"at":1,"asks":[],"other":${deep}}`, "Words", ""],
    ["the B-roll flags", `{"text":${words},"at":1,"asks":${notes},"broll":${deep}}`, "Words", "Check this"],
    ["one of its asks", `{"text":${words},"at":1,"asks":[{"id":"n","change":${deep},"answer":{"kind":"note","text":"Check this"}}]}`, "Words", "Check this"],
    ["the words", `{"text":${deep},"at":1,"asks":${notes}}`, "No words in this copy.", "Check this"],
    ["the time", `{"text":${words},"at":${deep},"asks":[]}`, "Words", ""],
  ]) for (const deleted of [false, true]) {
    const f = fixture([[key, family()], ...(deleted ? [deletedRecord(first, "a.md", [["draft:", raw]])] : [])], [["draft:my.md", draft]]);
    if (!deleted) f.local.set("script-editor:draft:a.md", raw);
    const page = await openReader(f.scan), at = page.buttons().findIndex(b => b.children[0].textContent === "a.md");
    assert.equal(page.buttons().length, 4, what);
    assert.equal(page.status.textContent, "Unreadable copies (1)", what);
    await page.buttons()[at].click();
    assert.equal(page.words.textContent, text, what);
    assert.equal(page.notes.textContent, noted, what);
    await page.details.onclick();
    assert.equal(page.downloads.length, 1, what);
    // A change in the part that is not shown still asks for a fresh look.
    const [item] = (await f.scan()).items.filter(i => i.name === "a.md"), later = raw.replace("[[]]", "[]");
    if (deleted) f.rows.get("deletedScript:" + first).local[0][1] = later; else f.local.set("script-editor:draft:a.md", later);
    assert.equal(await item.read(), null, what);
  }
});

test("a restored copy joins only the very draft that is kept at its place in the record", async () => {
  const raw = JSON.stringify(draft), other = JSON.stringify({ ...draft, text: "Other" });
  const count = async (local, number) => (await fixture([deletedRecord(first, "talk.md", local, { restoring: true })],
    ["a", "b"].map(end => [restoredKey(first, number, titled(end)), draft])).scan()).items.length;
  assert.equal(await count([["draft:", raw]], 0), 1);
  assert.equal(await count([], 99), 2, "an empty list");
  assert.equal(await count([["draft:", raw]], 1), 3, "a place past the end");
  assert.equal(await count([["draft:", other]], 0), 3, "other words at that place");
  assert.equal(await count([["brollList:", raw]], 0), 3, "a B-roll list takes no place");
});

test("a Deleted scripts record without its list of drafts is counted, so the page is never called empty", async () => {
  for (const damage of ["gone", undefined, null, "", {}]) {
    const [slot, record] = deletedRecord(first, "talk.md", damage);
    if (damage === "gone") delete record.local;
    const page = await openReader(fixture([[slot, record]]).scan);
    assert.equal(page.status.textContent, "Unreadable copies (1)", String(damage));
  }
  assert.equal((await openReader(fixture([deletedRecord(first, "talk.md", [])]).scan)).status.textContent, "No unsaved changes found.");
});

test("a damaged restoredTitle only costs a copy its full name", async () => {
  const slot = titled("a");
  for (const [title, shown] of [["{", "talk.md"], ["1", "talk.md"], ["\"\"", "talk.md"], [JSON.stringify("A longer talk.md"), "A longer talk.md"]]) {
    const f = fixture([["fileIds", []]], [["draft:" + slot, draft]]);
    f.local.set("script-editor:restoredTitle:" + slot, title);
    const { items, invalid } = await f.scan();
    assert.deepEqual([items.map(i => i.name), invalid], [[shown], 0], title);
    assert.deepEqual(await items[0].read(), draft);
  }
});

test("a damaged fileIds list only costs a copy its file's name", async () => {
  for (const [ids, shown] of [["?", "File on this computer"], [[null, { id: "abc123" }], "File on this computer"], [fileIds[1], "Talk.md"]]) {
    const { items, invalid } = await fixture([["fileIds", ids]], [["draft:" + fileKey("abc123"), draft]]).scan();
    assert.deepEqual([items.map(i => i.name), invalid], [[shown], 0]);
    assert.deepEqual(await items[0].read(), draft);
  }
});

test("a restored record without its list of drafts is counted and shows nothing", async () => {
  for (const local of ["gone", undefined, null, "", {}]) {
    const [slot, record] = deletedRecord(again, "talk.md", local, { restoring: false, restoredAs: titled("a") });
    if (local === "gone") delete record.local;
    const f = fixture([[slot, record]]);
    assert.equal((await f.scan()).items.length, 0);
    assert.equal((await openReader(f.scan)).status.textContent, "Unreadable copies (1)", String(local));
  }
});
