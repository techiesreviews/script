import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { functionSource } from "./helpers.mjs";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const menuCode = source.slice(source.indexOf("let recentChannel;"), source.indexOf('$("#menuOpen").addEventListener'));

function menu() {
  const document = { activeElement: null }, listeners = {};
  let broadcast;
  class BroadcastChannel {
    addEventListener(type, fn) { if (type === "message") broadcast = fn; }
    postMessage() {}
  }
  const element = (_, className) => ({
    className, children: [], dataset: {}, hidden: false, isConnected: true,
    append(...items) {
      for (const child of items) child.parentElement = this;
      this.children.push(...items);
    },
    insertBefore(child, next) {
      child.parentElement = this;
      this.children.splice(this.children.indexOf(next), 0, child);
    },
    replaceChildren(...items) {
      if (document.activeElement?.parentElement?.parentElement === this) document.activeElement = null;
      this.children = [];
      this.append(...items);
    },
    addEventListener(type, fn) { this[type] = fn; },
    focus() { document.activeElement = this; }, setAttribute(key, value) { this[key] = value; }, insertAdjacentHTML() {}, hidePopover() {}, matches: () => true,
    querySelector(selector) { return this.children.find((el) => selector === "." + el.className); },
  });
  const list = element(), search = element(), popover = element(), opened = [];
  const rows = () => list.children.filter((el) => el.className === "scripts__row");
  const visible = () => rows().filter((el) => !el.hidden);
  const names = () => visible().map((el) => el.children[0].children[0].textContent);
  const $ = (selector) => {
    if (selector === "#scriptList") return list;
    if (selector === "#scriptSearch") return search;
    if (selector === "#scriptMenu") return popover;
    if (selector.endsWith(" .scripts__open")) return (selector.includes(":not([hidden])") ? visible() : rows())[0]?.children[0];
  };
  let reads = 0;
  const context = vm.createContext({
    document, BroadcastChannel, setTimeout, addEventListener(type, fn) { listeners[type] = fn; },
    $, $$: rows, h: element, rowEnd: element, state: {}, fine: {}, icon: () => "", menuSlash: null,
    recentScripts: async () => { reads++; return ["Alpha", "Beta"].map((name) => ({ name, handle: { name } })); },
    sameFile: async (a, b) => a?.name === b?.name, keptFor: async () => null, openRecent: async (handle) => opened.push(handle.name),
  });
  vm.runInContext(source.slice(source.indexOf("let askedSeq ="), source.indexOf("let making =")), context);
  vm.runInContext(menuCode, context);
  return {
    context, names, opened, list, search, document, listeners, broadcast,
    close() { popover.matches = () => false; popover.toggle({ newState: "closed" }); },
    reads: () => reads,
    open: () => popover.toggle({ newState: "open" }),
    type(value) { search.value = value; return search.input(); },
    enter: () => search.keydown({ key: "Enter", preventDefault() {} }),
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("recent search filters the open list and Enter opens the first visible match", async () => {
  const m = menu();
  m.open();
  await settle();
  await m.type(" BETA ");
  assert.deepEqual(m.names(), ["Beta"]);
  await m.enter();
  assert.deepEqual(m.opened, ["Beta"]);
  await m.type("missing");
  assert.deepEqual(m.names(), []);
  await m.enter();
  assert.deepEqual(m.opened, ["Beta"]);
  await m.type("");
  assert.deepEqual(m.names(), ["Alpha", "Beta"]);
  assert.equal(m.reads(), 1);
  m.open();
  await settle();
  assert.equal(m.reads(), 2);
});

test("typing during a slow listing uses the latest query without starting more reads", async () => {
  const m = menu(), load = m.context.recentScripts;
  const gate = Promise.withResolvers();
  m.context.recentScripts = async () => { const rows = await load(); await gate.promise; return rows; };
  m.open();
  m.type("a");
  m.type("bet");
  gate.resolve();
  await settle();
  assert.deepEqual(m.names(), ["Beta"]);
  assert.equal(m.reads(), 1);
});

test("the current script can change names without changing handles", async () => {
  const m = menu();
  Object.assign(m.context.state, { doc: {}, handle: null, name: "Demo" });
  m.open();
  await settle();
  m.context.state.name = "Draft";
  await m.context.refreshRows();
  assert.deepEqual(m.names(), ["Draft", "Alpha", "Beta"]);
});

async function browserMenu() {
  const m = menu();
  m.context.recentScripts = async () => [{ browser: true, name: "Beta", handle: { name: "Beta", id: 1 } }];
  m.open();
  await settle();
  m.button = () => m.list.children[0].children[1];
  return m;
}

test("filtering cancels Delete even when the button never took focus", async () => {
  const m = await browserMenu();
  await m.button().click();
  assert.ok("confirm" in m.button().dataset);
  m.type("other");
  m.type("");
  assert.ok(!("confirm" in m.button().dataset));
});

test("a refreshed menu keeps a pending deletion and its refusal", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  let attempts = 0;
  m.context.deleteBrowserScript = () => { attempts++; return gate.promise; };
  await m.button().click();
  const deleting = m.button().click();
  await m.context.renderScriptList();
  assert.equal(m.button().disabled, true);
  m.type("be");
  assert.equal(m.button().disabled, true);
  gate.resolve(false);
  await deleting;
  assert.equal(m.button().textContent, "In use elsewhere");
  await m.context.renderScriptList();
  assert.equal(m.button().textContent, "In use elsewhere");
  assert.equal(m.document.activeElement, m.button());
  m.button().blur();
  assert.ok(!("refused" in m.button().dataset));
  assert.equal(attempts, 1);
});

test("browser file changes notify menus after completion independently of history", async () => {
  const m = menu(), changes = [];
  m.context.recentChanged = () => changes.push("changed");
  const gate = Promise.withResolvers();
  const files = Object.fromEntries(["create", "rename", "discard", "remove", "afterMove", "list"].map((key) => [key, () => gate.promise]));
  const watched = m.context.watchBrowserScripts(files);
  const done = Object.keys(files).map((key) => watched[key]());
  assert.deepEqual(changes, []);
  gate.resolve(true);
  await Promise.all(done);
  assert.equal(changes.length, 4, "renames notify only after updating history");
});

test("blocked changes leave the open menu alone and a partial creation refreshes it", async () => {
  const m = menu();
  let changes = 0;
  m.context.recentChanged = () => { changes++; };
  const blocked = async () => false;
  const watched = m.context.watchBrowserScripts({
    rename: blocked, discard: blocked, remove: blocked, afterMove: async () => {},
    create: async (taken) => { throw Object.assign(new Error("create failed"), { taken }); },
  });
  for (const key of ["rename", "discard", "remove"]) assert.equal(await watched[key](), false);
  await assert.rejects(watched.create(true));
  assert.equal(changes, 0);
  await watched.afterMove();
  assert.equal(changes, 1);
  await assert.rejects(watched.create(false));
  assert.equal(changes, 2);
});

test("a rejected deletion releases the replacement button for a fresh confirmation", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  let attempts = 0;
  m.context.deleteBrowserScript = () => ++attempts === 1 ? gate.promise : false;
  await m.button().click();
  const deleting = m.button().click();
  await m.context.renderScriptList();
  gate.reject(new Error("lock unavailable"));
  await deleting;
  assert.equal(m.button().disabled, false);
  assert.ok(!("confirm" in m.button().dataset));
  await m.button().click();
  assert.equal(attempts, 1);
  await m.button().click();
  assert.equal(attempts, 2);
  assert.equal(m.button().textContent, "In use elsewhere");
});

test("an open menu keeps rows and focus during a second tab's refresh, a closed menu does no reads", async () => {
  const m = menu(), load = m.context.recentScripts, gate = Promise.withResolvers();
  m.open();
  await settle();
  m.list.children[1].children[0].focus();
  m.context.recentScripts = async () => { const rows = await load(); await gate.promise; return rows.reverse(); };
  m.broadcast();
  assert.deepEqual(m.names(), ["Alpha", "Beta"]);
  assert.deepEqual(m.opened, []);
  gate.resolve();
  await settle();
  assert.deepEqual(m.names(), ["Beta", "Alpha"]);
  assert.equal(m.document.activeElement, m.list.children[0].children[0]);
  m.close();
  m.broadcast();
  await settle();
  assert.equal(m.reads(), 2);
});

test("a refreshed row keeps focus on the same file when two files have the same name", async () => {
  const m = menu();
  const files = [1, 2].map(id => ({ name: "script.md", handle: { id } }));
  m.context.recentScripts = async () => files;
  m.context.sameFile = async (a, b) => a.id === b.id;
  m.open();
  await settle();
  m.list.children[0].children[1].focus();
  files.reverse();
  await m.context.renderScriptList();
  assert.equal(m.document.activeElement, m.list.children[1].children[1]);
});

test("a refresh waits for a row press to finish and leaves focus in search if the user moved it", async () => {
  const m = menu();
  m.open();
  await settle();
  const row = m.list.children[0];
  row.children[0].focus();
  m.list.pointerdown({ pointerId: 3, isPrimary: true, button: 0 });
  m.broadcast();
  await settle();
  assert.equal(m.list.children[0] === row, true);
  m.listeners.pointerup({ pointerId: 3 });
  assert.equal(m.list.children[0] === row, true, "click still has a target");
  m.search.focus();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(m.list.children[0] === row, false);
  assert.equal(m.document.activeElement, m.search);
});

test("Enter during a refresh uses the fresh match unless the search changes or closes", async () => {
  for (const action of ["wait", "type", "close", "blur"]) {
    const m = menu(), gate = Promise.withResolvers();
    m.open();
    await settle();
    m.context.recentScripts = () => gate.promise;
    m.search.focus();
    m.broadcast();
    m.enter();
    assert.deepEqual(m.opened, []);
    if (action === "type") m.type("bet");
    if (action === "close") m.close();
    if (action === "blur") m.search.blur();
    gate.resolve([{ name: "Beta", handle: { name: "Beta" } }]);
    await settle();
    assert.deepEqual(m.opened, action === "wait" ? ["Beta"] : []);
  }
});

test("Delete stays armed across a refresh but not when the file leaves the list", async () => {
  const m = await browserMenu(), load = m.context.recentScripts;
  await m.button().click();
  await m.context.renderScriptList();
  assert.ok("confirm" in m.button().dataset);
  m.context.recentScripts = async () => [];
  await m.context.renderScriptList();
  m.context.recentScripts = load;
  await m.context.renderScriptList();
  assert.ok(!("confirm" in m.button().dataset));
});

test("deleting a browser file refreshes the menu even without a history write", async () => {
  assert.match(source, /const copies = watchBrowserScripts\(createLeftCopies\(/);
  const m = await browserMenu();
  const watched = m.context.watchBrowserScripts({ remove: async () => {
    m.context.recentScripts = async () => [];
    return true;
  } });
  m.context.deleteBrowserScript = () => watched.remove("Beta");
  await m.button().click();
  await m.button().click();
  await settle();
  assert.deepEqual(m.names(), []);
});

test("filtering after a title change reads the list once under the new name", async () => {
  const m = menu();
  Object.assign(m.context.state, { doc: {}, handle: null, name: "Demo" });
  m.open();
  await settle();
  m.context.state.name = "Draft";
  await m.type("d");
  await settle();
  assert.deepEqual(m.names(), ["Draft"]);
  assert.equal(m.reads(), 2);
});

test("Delete confirmation does not transfer to a different file of the same name", async () => {
  const m = await browserMenu();
  await m.button().click();
  m.context.sameFile = async () => false;
  await m.context.renderScriptList();
  assert.ok(!("confirm" in m.button().dataset));
});

test("a refusal while reopening the list stays with the same file", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers(), load = m.context.recentScripts;
  const rows = Promise.withResolvers();
  m.context.deleteBrowserScript = () => gate.promise;
  await m.button().click();
  const deleting = m.button().click();
  m.button().isConnected = false;
  m.close();
  m.context.$("#scriptMenu").matches = () => true;
  m.context.recentScripts = () => rows.promise;
  m.open();
  gate.resolve(false);
  await deleting;
  rows.resolve(await load());
  await settle();
  assert.ok("refused" in m.button().dataset);
  m.context.sameFile = async () => false;
  await m.context.renderScriptList();
  assert.ok(!("refused" in m.button().dataset));
});

test("a refused deletion leaves no notice for a row that has gone", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  m.context.deleteBrowserScript = () => gate.promise;
  await m.button().click();
  const deleting = m.button().click();
  m.button().isConnected = false;
  m.context.recentScripts = async () => [];
  await m.context.renderScriptList();
  gate.resolve(false);
  await deleting;
  assert.equal(vm.runInContext("menuDeletes.size", m.context), 0);
});

function delayedSearch(current = false) {
  const m = menu(), gate = Promise.withResolvers(), first = { name: "First" };
  if (current) Object.assign(m.context.state, { doc: {}, handle: first, name: first.name });
  m.context.recentScripts = () => gate.promise;
  m.context.permitted = async () => true;
  m.context.openHandle = async (handle, { mine }) => {
    if (vm.runInContext("askedSeq", m.context) === mine) m.opened.push(handle.name);
  };
  vm.runInContext(functionSource("openRecent"), m.context);
  m.open();
  m.enter();
  return { ...m, finish() { gate.resolve([{ name: first.name, handle: first }]); return settle(); } };
}

for (const current of [false, true]) {
  test(`delayed Enter cannot replace a newer open when the first row is ${current ? "current" : "another file"}`, async () => {
    const m = delayedSearch(current);
    const newer = vm.runInContext("takeNumber()", m.context);
    await m.finish();
    assert.equal(vm.runInContext("askedSeq", m.context), newer);
    assert.deepEqual(m.opened, []);
  });
}

test("Enter reserves its place before a later request starts a slow lookup", async () => {
  const m = delayedSearch();
  const later = vm.runInContext("++numbers", m.context);
  await m.finish();
  assert.deepEqual(m.opened, ["First"]);
  assert.ok(vm.runInContext("askedSeq", m.context) < later);
});

test("focus follows the renamed file even when another file takes its old name", async () => {
  const m = await browserMenu();
  const renamed = m.list.children[0].children[0];
  renamed.focus();
  m.context.sameFile = async (a, b) => a.id === b?.id;
  m.context.recentScripts = async () => [
    { browser: true, name: "Beta", handle: { name: "Beta", id: 2 } },
    { browser: true, name: "Changed", handle: { name: "Changed", id: 1 } },
  ];
  await m.context.renderScriptList();
  assert.ok(m.document.activeElement === m.list.children[1].children[0]);
});

test("a confirmed browser rename restores focus when Chrome invalidates the old handle", async () => {
  const m = await browserMenu();
  m.list.children[0].children[0].focus();
  m.context.sameFile = async () => false;
  m.context.recentScripts = async () => [
    { browser: true, name: "Beta", handle: { name: "Beta", id: 2 } },
    { browser: true, name: "Changed", handle: { name: "Changed", id: 3 } },
  ];
  m.broadcast({ data: { type: "renamed", from: "Beta", to: "Changed" } });
  await settle();
  assert.ok(m.document.activeElement === m.list.children[1].children[0]);
  assert.deepEqual(m.opened, []);
});

test("a rename moves only focus, never Delete or the current script", async () => {
  const m = await browserMenu();
  m.button().focus();
  await m.button().click();
  m.context.sameFile = async () => false;
  m.context.recentScripts = async () => [{ browser: true, name: "Changed", handle: { name: "Changed" } }];
  m.broadcast({ data: { type: "renamed", from: "Beta", to: "Changed" } });
  await settle();
  assert.ok(m.document.activeElement === m.list.children[0].children[0]);
  assert.ok(!("confirm" in m.button().dataset));
  assert.deepEqual(m.opened, []);
});

test("focus stays in the list when a replacement is unconfirmed or filtered out", async () => {
  for (const hidden of [false, true]) {
    const m = await browserMenu();
    if (hidden) m.type("beta");
    m.list.children[0].children[0].focus();
    m.context.sameFile = async () => false;
    m.context.recentScripts = async () => [{ browser: true, name: "Changed", handle: { name: "Changed" } }];
    m.broadcast({ data: hidden ? { type: "renamed", from: "Beta", to: "Changed" } : null });
    await settle();
    assert.ok(m.document.activeElement === m.list);
    assert.deepEqual(m.opened, []);
  }
});

test("typing after a title change cancels Delete before the list reloads", async () => {
  const m = await browserMenu();
  await m.button().click();
  assert.ok("confirm" in m.button().dataset);
  m.context.state.name = "New title";
  m.type("b");
  await settle();
  assert.ok(!("confirm" in m.button().dataset));
});

test("the replacement file keeps its Delete button when the old deletion finishes", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  m.context.deleteBrowserScript = () => gate.promise;
  await m.button().click();
  const deleting = m.button().click();
  m.context.sameFile = async (a, b) => a.id === b?.id;
  m.context.recentScripts = async () => [{ browser: true, name: "Beta", handle: { name: "Beta", id: 2 } }];
  await m.context.renderScriptList();
  const disabledDuring = !!m.button().disabled;
  gate.resolve(true);
  await deleting;
  assert.equal(!!m.button().disabled, false);
  assert.equal(disabledDuring, false);
  assert.ok(!("refused" in m.button().dataset));
});

test("late failures from an old deletion leave the replacement's confirmation alone", async () => {
  for (const reply of ["refused", "rejected"]) {
    const m = await browserMenu(), gate = Promise.withResolvers();
    m.context.deleteBrowserScript = () => gate.promise;
    await m.button().click();
    const deleting = m.button().click();
    m.context.sameFile = async () => false;
    await m.context.renderScriptList();
    await m.button().click();
    if (reply === "refused") gate.resolve(false);
    else gate.reject(new Error("save failed"));
    await deleting;
    assert.ok("confirm" in m.button().dataset);
    assert.ok(!("refused" in m.button().dataset));
  }
});

test("successful deletion releases a redrawn button even when the browser reuses the handle", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  m.context.deleteBrowserScript = () => gate.promise;
  await m.button().click();
  const deleting = m.button().click();
  await m.context.renderScriptList();
  assert.equal(m.button().disabled, true);
  gate.resolve(true);
  await deleting;
  assert.equal(m.button().disabled, false);
});

test("a late refusal leaves focus in the search field when the user moved there", async () => {
  const m = await browserMenu(), gate = Promise.withResolvers();
  m.context.deleteBrowserScript = () => gate.promise;
  await m.button().click();
  const deleting = m.button().click();
  m.search.focus();
  m.type("be");
  gate.resolve(false);
  await deleting;
  assert.ok(m.document.activeElement === m.search);
  assert.ok("refused" in m.button().dataset);
});

test("a filtered refresh builds only matches and clearing restores the ordered list without a read", async () => {
  const m = menu();
  const files = ["Zero", "A1", "Two", "A3", "Four"].map(name => ({ name, handle: { name } }));
  let reads = 0;
  m.context.recentScripts = async () => { reads++; return files; };
  Object.assign(m.context.state, { doc: {}, name: "Two", handle: files[2].handle });
  m.open();
  await settle();
  m.type("a");
  m.list.children[3].children[0].focus();
  await m.context.renderScriptList();
  assert.deepEqual(m.names(), ["A1", "A3"]);
  assert.equal(m.list.children.length, 3, "two rows and the empty-state element");
  const focused = m.document.activeElement;
  assert.equal(focused.children[0].textContent, "A3");
  m.type("o");
  assert.deepEqual(m.names(), ["Zero", "Two", "Four"]);
  assert.equal(m.list.children[2].children[0]["aria-current"], "true");
  m.type("");
  assert.deepEqual(m.names(), files.map(file => file.name));
  assert.ok(m.list.children[3].children[0] === focused);
  assert.equal(reads, 2);
});

test("clearing a search after a refresh with no matches restores updated file names", async () => {
  const m = await browserMenu();
  m.type("missing");
  m.context.recentScripts = async () => [{ browser: true, name: "New", handle: { name: "New" } }];
  await m.context.renderScriptList();
  assert.equal(m.list.children.length, 1, "no hidden rows built");
  m.type("");
  assert.deepEqual(m.names(), ["New"]);
  await m.button().click();
  assert.ok("confirm" in m.button().dataset);
});
