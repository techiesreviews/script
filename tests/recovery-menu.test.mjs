import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { functionSource } from "./helpers.mjs";

function setup() {
  const events = [], document = {};
  const h = (tag, className) => ({
    tag, className, children: [], isConnected: true,
    append(...items) { this.children.push(...items); },
    addEventListener(type, fn) { this[type] = fn; },
    setAttribute(k,v) { this[k] = v; },
    focus() { document.activeElement = this; },
  });
  const copy = "beta-restored-" + crypto.randomUUID().replaceAll("-", "") + ".md";
  const held = { async restore(id) { events.push(id); return copy; } };
  const ctx = vm.createContext({
    h, clock: () => "11:00", document, recovery: async () => held,
    restoredScript: async (name, button) => events.push([name, button]),
    checkDeletedScripts() {},
  });
  vm.runInContext(functionSource("recoveryRow"), ctx);
  const item = { id: "unique-id", name: "beta.md", date: 1 };
  return { ctx, item, events, held, copy };
}

test("the browser label survives a reload, without changing a real disk filename", () => {
  const path = "walk-restored-" + crypto.randomUUID().replaceAll("-", "") + ".md";
  const store = new Map(), ctx = vm.createContext({ store, state: { name: path, inBrowser: true } });
  vm.runInContext(functionSource("displayName"), ctx);
  assert.equal(ctx.displayName(), "walk.md");
  assert.equal(ctx.displayName(path, false), path);
  store.set("restoredTitle:" + path, "walk with a longer original name.md");
  assert.equal(ctx.displayName(), "walk with a longer original name.md");
  assert.equal(ctx.displayName("walk-restored-1.md", true), "walk-restored-1.md");
});

test("deleted scripts can be reached with and without a script open", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["menuDeleted", "emptyDeleted"]) {
    assert.ok(html.includes('id="' + id + '" popovertarget="deletedMenu"'));
  }
  assert.ok(html.includes("Deleted scripts") && html.includes("30 days"));
});

for (const action of ["Restore", "Undo"]) {
  test(action + " passes the private path once but shows the original title", async () => {
    const { ctx, item, events, copy } = setup();
    const row = ctx.recoveryRow(item, action);
    assert.equal(row.tag, "button");
    assert.ok(row["aria-label"].includes(action) && row["aria-label"].includes(item.name));
    await Promise.all([row.click(), row.click()]);
    assert.deepEqual(events, ["unique-id", [copy, row]]);
    assert.equal(row.children[0].textContent, item.name);
    assert.equal(row["aria-label"], "Restored " + item.name);
  });
}

test("a failed restore can be retried on the same row", async () => {
  const { ctx, item, held, events } = setup();
  const restore = held.restore;
  held.restore = async () => { throw Error("full"); };
  const row = ctx.recoveryRow(item, "Restore");
  await row.click();
  assert.equal(row.disabled, false);
  assert.match(row["aria-label"], /try again/i);
  held.restore = restore;
  await row.click();
  assert.equal(events[0], item.id);
});
