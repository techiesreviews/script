import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const menuCode = source.slice(source.indexOf("const rowData ="), source.indexOf('$("#menuOpen").addEventListener'));

function menu() {
  const element = (_, className) => ({
    className, children: [], dataset: {}, hidden: false,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, fn) { this[type] = fn; },
    focus() {}, setAttribute() {}, insertAdjacentHTML() {}, hidePopover() {}, matches: () => true,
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
    $, $$: rows, h: element, rowEnd: element, state: {}, fine: {}, icon: () => "", menuSlash: null,
    recentScripts: async () => { reads++; return ["Alpha", "Beta"].map((name) => ({ name, handle: { name } })); },
    sameFile: async () => false, keptFor: async () => null, openRecent: async (handle) => opened.push(handle.name),
  });
  vm.runInContext(menuCode, context);
  return {
    context, names, opened, list, reads: () => reads,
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
  m.context.recentScripts = async () => [{ browser: true, name: "Beta", handle: { name: "Beta" } }];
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
  assert.equal(changes.length, 5);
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
