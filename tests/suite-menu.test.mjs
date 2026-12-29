import { test } from "node:test";
import assert from "node:assert/strict";
import { TechiesSuiteElement } from "../public/suite/suite-nav.js";
import { createStudioHelper } from "../public/studio-helper.js";

// Run the shared menu's own change and key handlers with a local Studio stand-in.
function picker(t) {
  const menu = new TechiesSuiteElement();
  const root = { querySelectorAll: () => [] };
  const button = () => ({
    focus() { root.activeElement = this; },
    closest: () => null,
    setAttribute() {},
    addEventListener(type, fn) { this[type] = fn; },
  });
  const trigger = button(), link = button(), notice = {};
  const select = {
    ...button(), tagName: "SELECT",
    set innerHTML(_) { this.ids = []; },
    appendChild(option) {
      this.ids.push(option.value);
      if (option.selected) this.value = option.value;
    },
  };
  const pop = { ...button(), querySelectorAll: () => [select, link] };
  const parts = { ".trigger": trigger, ".pop": pop, ".video-row": {}, ".video-select": select, ".video-note": notice };
  root.querySelector = name => parts[name] ?? null;
  menu.shadowRoot = root;
  menu.getAttribute = () => null;
  menu.hasAttribute = name => name === "enable-helper";
  globalThis.document = { createElement: () => ({}) };
  t.after(() => { delete globalThis.document; });
  menu._render();
  menu._helperConnected = true;
  menu._helperActiveId = "a";
  const videos = ["a", "b", "c"].map(id => ({ id }));
  menu.setVideos(videos, "a");
  menu.open();
  select.focus();

  const opened = [], refused = [], pending = [];
  const state = { doc: {} };
  const helper = createStudioHelper({
    getState: () => state, isDirty: () => false,
    async loadScript(handle) {
      opened.push(handle.videoId);
      state.handle = handle;
      return true;
    },
  });
  state.handle = helper.makeHandle("a");
  menu.dispatchEvent = ({ type, detail }) => {
    if (type === "techies:videorefused") refused.push(detail);
    if (type === "techies:videoselect") pending.push(helper.onVideoSelect(detail));
    if (type === "techies:helperready") pending.push(helper.onHelperReady(detail));
  };
  const replies = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") return replies.shift();
    if (url.endsWith("/api/videos")) return Response.json({ videos: videos.filter(v => v.id !== "b") });
    return Response.json({ id: "a" });
  });
  async function pick(id, response) {
    replies.push(response);
    select.value = id;
    await select.change();
    await Promise.all(pending);
  }
  return { menu, root, trigger, pop, select, notice, opened, refused, state, pick };
}

test("a refused Studio switch restores the picker, keeps the script and lets the next choice open", async t => {
  const p = picker(t);
  const original = p.state.handle;
  await p.pick("b", new Response(null, { status: 404 }));
  assert.deepEqual(p.refused, [{ id: "b", restoredId: "a" }]);
  assert.match(p.notice.textContent, /could not open/);
  assert.equal(p.select.value, "a");
  assert.deepEqual(p.select.ids, ["a", "c"]);
  assert.equal(p.state.handle, original);
  assert.deepEqual(p.opened, []);
  assert.equal(p.root.activeElement, p.select);
  await p.pick("c", Response.json({ id: "c" }));
  assert.equal(p.notice.textContent, "");
  assert.equal(p.select.value, "c");
  assert.deepEqual(p.opened, ["c"]);
  assert.equal(p.state.handle.videoId, "c");
});

test("a late Studio refusal cannot undo the next script choice", async t => {
  const p = picker(t);
  const delayed = Promise.withResolvers();
  const first = p.pick("b", delayed.promise);
  await p.pick("c", Response.json({ id: "c" }));
  delayed.resolve(new Response(null, { status: 404 }));
  await first;
  assert.equal(p.select.value, "c");
  assert.deepEqual(p.opened, ["c"]);
  assert.deepEqual(p.refused, []);
  assert.equal(p.notice.textContent, "");
});

test("after a refusal the picker keeps its arrow keys and Escape returns focus to the menu button", async t => {
  const p = picker(t);
  await p.pick("b", new Response(null, { status: 409 }));
  for (const key of ["ArrowDown", "ArrowUp"]) {
    p.pop.keydown({ key, preventDefault: () => assert.fail(key) });
    assert.equal(p.root.activeElement, p.select);
  }
  p.menu._onDocKeyDown({ key: "Escape", stopPropagation() {} });
  assert.equal(p.pop.hidden, true);
  assert.equal(p.notice.textContent, "");
  assert.equal(p.root.activeElement, p.trigger);
});

for (const seq of [2, 0]) {
  test("an older helper restarting at " + seq + " refreshes once and reports one active video", async t => {
    const menu = new TechiesSuiteElement();
    menu.getAttribute = () => null;
    menu._helperActiveId = "a";
    const ready = [], events = [], polls = [], reads = [];
    menu.dispatchEvent = ({ type, detail }) => {
      if (type === "techies:helperready") ready.push(detail);
      if (type === "techies:helperevent") events.push(detail);
    };
    const change = { type: "active-changed", videoId: "b" };
    const replay = { ...change, seq };
    const videos = [{ id: "a" }, { id: "b" }];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const path = new URL(url).pathname;
      if (path === "/api/events/poll") {
        polls.push(JSON.parse(options.body).since);
        if (polls.length === 1) return Response.json({ seq, events: [] });
        if (seq && polls.length === 2) return Response.json({ seq, events: [replay] });
        return new Response(null, { status: 503 });
      }
      reads.push(path);
      return Response.json(path === "/api/videos" ? { videos } : { id: "b" });
    });

    await menu._pollHelper(8, new AbortController().signal);
    assert.deepEqual(polls, seq ? [8, 0, seq] : [8, 0]);
    assert.deepEqual(reads.sort(), ["/api/active", "/api/videos"]);
    assert.deepEqual(ready, [{ videos, activeId: "b", reconnected: true }]);
    assert.deepEqual(events, [seq ? replay : change]);
  });
}
