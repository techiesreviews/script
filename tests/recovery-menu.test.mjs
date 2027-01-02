import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { functionSource } from "./helpers.mjs";
import * as Aside from "../public/aside.js";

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

for (const mode of ["blocked", "directory error", "list error", "empty", "held"]) {
  test("both Deleted scripts buttons after " + mode, async () => {
    const buttons = { "#menuDeleted": {}, "#emptyDeleted": {} };
    const ctx = vm.createContext({
      $: id => buttons[id], document: {}, deletedCheck: 0,
      localStorage: { get length() {
        if (mode === "blocked" || mode === "list error") throw new Error("blocked");
        return 0;
      } },
      deletedFolder: async () => {
        if (mode === "blocked" || mode === "directory error") throw new Error("no directory");
        return {};
      },
      recovery: async () => ({ hasDeleted: async () => {
        if (mode === "list error") throw new Error("retry later");
        return mode === "held";
      } }),
    });
    vm.runInContext(["showDeleted", "refreshDeleted"].map(functionSource).join("\n"), ctx);
    await ctx.refreshDeleted();
    const hidden = mode === "blocked" || mode === "empty";
    assert.deepEqual(Object.values(buttons).map(b => b.hidden), [hidden, hidden]);
  });
}

test("deleted scripts can be reached with and without a script open", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["menuDeleted", "emptyDeleted"]) {
    assert.ok(html.includes('id="' + id + '" popovertarget="deletedMenu"'));
  }
  assert.ok(html.includes("Deleted scripts") && html.includes("30 days"));
});

for (const opening of [true, false]) {
  test("answer_ask names the recovered script when " + (opening ? "opening" : "set aside"), () => {
    const aside = { name: setup().copy, browser: true, asks: [{ id: "one", scope: "script" }] };
    const ctx = vm.createContext({ Aside, asides: [aside], state: { asks: [] }, store: new Map(),
      WebSocket: { OPEN: 1 }, isOpening: () => opening });
    vm.runInContext(functionSource("displayName") + "\n" + functionSource("handleCall"), ctx);
    let reply;
    ctx.handleCall({ id: 1, tool: "answer_ask", args: { askId: "one" } },
      { readyState: 1, send: message => { reply = JSON.parse(message); } });
    assert.match(reply.error, opening ? /beta\.md is opening now/ : /beta\.md, which is not open now/);
    assert.doesNotMatch(reply.error, /-restored-/);
  });
}

test("a stored time that is no possible date is left out and never stops the list of scripts", async () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const clock = /^const clock = [^]*?\n};/m.exec(app)[0], good = 1700000000000;
  for (const bad of [8.64e15 + 1, 1n, true, String(good), NaN, {}, [good]]) {
    const { ctx, item } = setup(), says = [];
    Object.assign(ctx, { state: { savedText: "" }, scriptKey() {}, setBrollFlags() {}, restoreDraft() {}, discardDraft() {}, showBanner: text => says.push(text),
      saving: { drafts: { offer: () => ({ draft: { at: ctx.at } }) } }, sameFile: async () => false, displayName: name => name,
      recentScripts: async () => [{ name: "a.md", at: bad }, { name: "b.md", at: good }, { name: "c.md" }] });
    vm.runInContext(clock.replace("const clock", "clock") + "\n" + ["storedDate", "offerDraft", "scriptList"].map(functionSource).join("\n"), ctx);
    const row = ctx.recoveryRow({ ...item, date: bad }, "Restore");
    assert.equal(row.children[1].textContent, "", typeof bad);
    assert.equal(row["aria-label"], "Restore beta.md");
    for (ctx.at of [bad, good]) ctx.offerDraft();
    assert.equal(says[0], "Unsaved changes");
    assert.match(says[1], /^Unsaved changes from .*\d\d:\d\d$/);
    assert.equal((await ctx.scriptList()).recent.map(r => r.openedAt).join(), ",2023-11-14T22:13:20.000Z,", typeof bad);
  }
});

for (const action of ["Restore", "Undo"]) {
  test(action + " shows work in progress, then offers a retry on failure", async () => {
    const { ctx, item, held } = setup();
    const work = Promise.withResolvers();
    held.restore = () => work.promise;
    const row = ctx.recoveryRow(item, action);
    const pending = row.click();
    await Promise.resolve();
    assert.equal(row.disabled, true);
    assert.equal(row.children[2].textContent, "Restoring…");
    assert.equal(row["aria-busy"], "true");
    assert.equal(row["aria-label"], "Restoring beta.md");
    work.reject(Error("quota"));
    await pending;
    assert.equal(row.disabled, false);
    assert.equal(row["aria-busy"], "false");
    assert.equal(row.children[2].textContent, "Try again");
  });

  test(action + " passes the private path once but shows the original title", async () => {
    const { ctx, item, events, copy } = setup();
    const row = ctx.recoveryRow(item, action);
    assert.equal(row.tag, "button");
    assert.ok(row["aria-label"].includes(action) && row["aria-label"].includes(item.name));
    await Promise.all([row.click(), row.click()]);
    assert.deepEqual(events, ["unique-id", [copy, row]]);
    assert.equal(row.children[0].textContent, item.name);
    assert.equal(row["aria-label"], "Restored " + item.name);
    assert.equal(row["aria-busy"], "false");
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
