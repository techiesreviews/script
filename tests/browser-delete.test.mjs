import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createLeftCopies, tabLocks } from "../public/saving.js";
import { functionSource } from "./helpers.mjs";
import * as Aside from "../public/aside.js";

// Exercise the editor's two clicks, the storage lock and removal in a private directory.
// Like a path-based browser handle, an old handle can still read a new file under its name.
const file = (words, modified = 1) => new File([words], "Beta.md", { lastModified: modified });
async function menu({ arm = true } = {}) {
  const files = new Map([["Beta.md", file("first")]]), removed = [], held = [], dropped = [];
  const locks = tabLocks(), hooks = {};
  const handle = (name) => ({
    name, kind: "file", isSameEntry: async (other) => name === other.name && !hooks.different,
    async getFile() {
      if (!files.has(name)) throw new DOMException("Gone", "NotFoundError");
      return files.get(name);
    },
  });
  const dir = {
    async *values() { for (const name of files.keys()) yield handle(name); },
    async getFileHandle(name) {
      if (hooks.check) await hooks.check;
      if (!files.has(name)) throw new DOMException("Gone", "NotFoundError");
      return handle(name);
    },
    async removeEntry(name) {
      if (hooks.blocked) throw new DOMException("Blocked", "NoModificationAllowedError");
      removed.push(await files.get(name).text());
      files.delete(name);
    },
  };
  const hold = async (choice, verify) => {
    if (hooks.unsupported) throw new DOMException("Exclusive file writes unavailable", "NotSupportedError");
    const current = await verify();
    if (hooks.blocked) throw Error("move refused");
    held.push(await (await current.getFile()).text());
    files.delete(choice.name);
    return { id: "holding-id", name: choice.name };
  };
  const copies = createLeftCopies({ store: new Map(), dir: async () => dir, locks, hold });
  const h = (_, className) => ({
    className, dataset: {}, children: [], isConnected: true,
    append(item) { this.children.push(item); }, replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(type, fn) { this[type] = fn; }, setAttribute(key, value) { this[key] = value; }, focus() { ctx.document.activeElement = this; },
  });
  const list = h(), asides = [], notice = h(), search = Object.assign(h(), { value: "" });
  const ctx = vm.createContext({
    checkDeletedScripts() {}, showDeleted() {}, fine: { matches: true },
    recoveryRow: (item, action) => {
      assert.equal(item.id, "holding-id");
      return { textContent: action };
    },
    h, $: (id) => id === "#scriptList" ? list : id === "#scriptNotice" ? notice : search, icon: () => "", rowEnd: h,
    document: {}, lastHandle: null, state: {}, rowData: new WeakMap(), listToken: 0, listFor: null,
    copies, recentScripts: copies.list, deleting: [], saving: { idle: async () => {} }, nameShared: async () => false,
    Aside, asides, keptFor: async () => asides[0], dropKept: () => asides.splice(0),
    holdOpen: async () => {}, renderKept() {}, saveKept: () => dropped.push("wrote to another file"),
    forget: async () => dropped.push("history"), dropKeys: () => dropped.push("draft and B-roll"),
  });
  vm.runInContext(functionSource("displayName") + "\n" + functionSource("deleteBrowserScript") + "\n" + functionSource("renderScriptList"), ctx);
  await ctx.renderScriptList();
  const button = list.children[0].children[1];
  if (arm) {
    await button.click();
    assert.ok("confirm" in button.dataset);
  }
  return { ctx, list, button, files, removed, held, dropped, hooks, locks };
}

test("an old Delete confirmation cannot remove a replacement during a menu refresh", async () => {
  const m = await menu(), gate = Promise.withResolvers();
  m.files.set("Beta.md", file("other"));
  m.ctx.recentScripts = () => gate.promise;
  const refresh = m.ctx.renderScriptList();
  assert.ok(m.list.children[0].children[1] === m.button);
  const confirm = m.button.click();
  await new Promise(setImmediate);
  gate.resolve(await m.ctx.copies.list());
  await Promise.all([refresh, confirm]);
  assert.deepEqual(m.removed, [], "the replacement was removed");
  assert.equal(await m.files.get("Beta.md").text(), "other");
  assert.deepEqual(m.dropped, []);
});

test("Delete checks the selected version again under the lock after pending saves", async () => {
  const m = await menu();
  const request = m.locks.request.bind(m.locks);
  let checked = false;
  m.locks.request = (name, options, run) => request(name, options, async (lock) => {
    assert.equal(name, "script-editor:script:Beta.md");
    assert.ok(lock);
    checked = true;
    m.files.set("Beta.md", file("other")); // same length, time and path
    return run(lock);
  });
  const kept = { handle: { name: "Beta.md" }, writes: Promise.resolve(), asks: [], unseen: new Set() };
  m.ctx.asides.push(kept);
  await m.button.click();
  assert.equal(checked, true);
  assert.match(m.ctx.$("#scriptNotice").textContent, /Choose the script again/);
  assert.equal(await m.ctx.rowData.get(m.list.children[0]).file.text(), "other");
  assert.deepEqual(m.removed, []);
  assert.equal(await m.files.get("Beta.md").text(), "other");
  assert.deepEqual(m.dropped, []);
  assert.equal(m.ctx.asides[0], kept);
  assert.equal(!!kept.gone, false);
  assert.equal(m.ctx.deleting.length, 0);
});

for (const reason of ["renamed", "missing", "different handle", "changed time", "unreadable", "blocked"]) {
  test("Delete leaves the script and associated data alone when " + reason, async () => {
    const m = await menu();
    if (reason === "renamed") m.files.set("Moved.md", m.files.get("Beta.md"));
    if (reason === "renamed" || reason === "missing") m.files.delete("Beta.md");
    if (reason === "different handle") m.hooks.different = true;
    if (reason === "changed time") m.files.set("Beta.md", file("first", 2));
    if (reason === "unreadable") m.files.set("Beta.md", { size: 5, lastModified: 1, arrayBuffer: async () => { throw Error("unavailable"); } });
    if (reason === "blocked") m.hooks.blocked = true;
    const before = [...m.files.keys()];
    await m.button.click();
    assert.deepEqual(m.removed, []);
    assert.deepEqual([...m.files.keys()], before);
    assert.deepEqual(m.dropped, []);
    assert.match(m.button.textContent, /not deleted|couldn.t|can.t/i);
    assert.equal(m.button.disabled, false);
    assert.ok(!("confirm" in m.button.dataset));
  });
}

test("confirming the unchanged script moves it to holding and offers Undo on its row", async () => {
  const m = await menu();
  m.ctx.$("#scriptNotice").textContent = "Restored Beta.md";
  await m.button.click();
  assert.equal(m.ctx.$("#scriptNotice").textContent, "");
  assert.deepEqual(m.held, ["first"]);
  assert.deepEqual(m.removed, []);
  assert.equal(m.files.size, 0);
  assert.deepEqual(m.dropped, []);
  assert.equal(m.list.children[0].children[0].textContent, "Undo");
});

test("Delete refuses a different file before arming, even if its path and timestamp match", async () => {
  const m = await menu();
  const [old] = await m.ctx.copies.list();
  m.files.set("Beta.md", file("other"));
  await assert.rejects(m.ctx.copies.prepareRemoval(old));
  assert.deepEqual(m.removed, []);
  assert.equal(await m.files.get("Beta.md").text(), "other");
});

test("a replacement before the first click gets a fresh row and never inherits confirmation", async () => {
  const m = await menu({ arm: false }), gate = Promise.withResolvers();
  m.button.focus();
  m.files.set("Beta.md", file("other"));
  m.hooks.check = gate.promise;
  const click = m.button.click();
  await new Promise(setImmediate);
  assert.ok(!("confirm" in m.button.dataset));
  assert.notEqual(m.button.textContent, "Delete");
  await m.button.click(); // a second click during verification cannot confirm anything
  gate.resolve();
  await click;
  const notice = m.ctx.$("#scriptNotice");
  assert.match(notice.textContent, /Beta\.md changed.*choose.*again/i);
  const row = m.list.children.find((li) => li.className === "scripts__row");
  const fresh = row.children[1];
  assert.equal(m.ctx.document.activeElement, fresh);
  assert.notEqual(fresh, m.button);
  assert.ok(!("confirm" in fresh.dataset));
  assert.ok(!("confirm" in m.button.dataset));
  assert.equal(await m.ctx.rowData.get(row).file.text(), "other");
  await fresh.click();
  assert.ok("confirm" in fresh.dataset, "the new row needs its own confirmation");
  assert.deepEqual(m.removed, []);
  assert.deepEqual(m.dropped, []);
});

test("the search field takes focus if the script disappears before confirmation", async () => {
  const m = await menu({ arm: false });
  m.button.focus();
  m.files.clear();
  await m.button.click();
  assert.equal(m.ctx.document.activeElement, m.ctx.$("#scriptSearch"));
});

test("a missing row on touch moves focus to the notice without opening the keyboard", async () => {
  const m = await menu({ arm: false });
  m.ctx.fine.matches = false;
  m.button.focus();
  m.files.clear();
  await m.button.click();
  assert.equal(m.ctx.document.activeElement, m.ctx.$("#scriptNotice"));
  assert.match(m.ctx.document.activeElement.textContent, /Choose the script again/);
});

test("a failed browser lock query refuses Delete as in use elsewhere", async () => {
  const m = await menu({ arm: false });
  m.locks.query = async () => { throw Error("Unavailable"); };
  await m.button.click();
  assert.equal(m.button.textContent, "In use elsewhere");
  assert.ok(!("confirm" in m.button.dataset));
  assert.deepEqual(m.held, []);
});

test("an unexpected helper rejection leaves Delete unarmed and names the script to check again", async () => {
  const m = await menu({ arm: false });
  m.ctx.copies.elsewhere = async () => { throw Error("Unavailable"); };
  await m.button.click();
  assert.match(m.ctx.$("#scriptNotice").textContent, /Beta\.md.*Choose the script again/);
  assert.ok(!("confirm" in m.button.dataset));
  assert.deepEqual(m.held, []);
});

test("a browser without exclusive writes explains why Delete is unavailable", async () => {
  const m = await menu();
  m.hooks.unsupported = true;
  await m.button.click();
  assert.match(m.ctx.$("#scriptNotice").textContent, /browser can.t undo delete/i);
  assert.equal(m.button.textContent, "Not deleted");
  assert.ok(m.files.has("Beta.md"));
  assert.deepEqual(m.held, []);
});
