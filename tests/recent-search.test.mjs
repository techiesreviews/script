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
    setAttribute() {}, insertAdjacentHTML() {}, hidePopover() {}, matches: () => true,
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
    keptFor: async () => null, openRecent: async (handle) => opened.push(handle.name),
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
