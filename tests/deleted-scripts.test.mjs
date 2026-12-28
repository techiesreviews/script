import { test } from "node:test";
import assert from "node:assert/strict";
import { createLeftCopies, tabLocks } from "../public/saving.js";
import { createDeletedScripts, RETENTION, trustedTime } from "../public/deleted-scripts.js";

const name = "beta.md", time = 1700000000000;
const file = (words = "first") => new File([words], name, { lastModified: time });
const missing = () => new DOMException("Gone", "NotFoundError");

function setup() {
  const hooks = {}, locks = tabLocks();
  const live = new Map([[name, file()]]), trash = new Map();
  const history = { name, browser: true, at: 123 };
  const db = new Map([["recent", [history]], ["broll:" + name, { name: "link" }], ["brollList:" + name, "shots"]]);
  const raw = new Map([["draft:" + name, "draft"], ["tabDraft:abc:" + name, "words"], ["tabDraft:abc:other.md", "leave"]]);
  function directory(files) {
    return {
      files,
      async *values() { for (const n of files.keys()) yield await this.getFileHandle(n); },
      async getFileHandle(n) {
        if (!files.has(n)) throw missing();
        const handle = {
          name: n, kind: "file", isSameEntry: async h => h.name === n,
          getFile: async () => files.get(n),
          async move(to, dest) {
            hooks.beforeMove?.();
            if (hooks.failMove) throw Error("move failed");
            if (!files.has(n)) throw missing();
            assert.ok(!to.files.has(dest), "never overwrite an existing destination");
            to.files.set(dest, files.get(n));
            files.delete(n);
            hooks.afterMove?.();
          },
        };
        if (hooks.unsupported) delete handle.move;
        return handle;
      },
      async removeEntry(n) {
        assert.ok(files === trash, "never permanently delete an active script");
        files.delete(n);
      },
    };
  }
  const dir = directory(live), holding = directory(trash);
  const local = {
    keys: () => [...raw.keys()], read: key => raw.get(key) ?? null,
    write(key, value) { if (hooks.full || key === hooks.partial) throw Error("quota"); raw.set(key, value); },
    remove: key => raw.delete(key),
  };
  const idb = {
    async read(key) { return db.get(key); },
    async put(key, value) { if (hooks.full) throw Error("quota"); db.set(key, value); },
    async erase(key) { db.delete(key); },
    async editRecent(change, pairs) {
      if (hooks.full) throw Error("quota");
      for (const [key, , old] of pairs) {
        if ((db.get(key) ?? null) !== (old ?? null)) throw Error("changed");
      }
      const rows = change(db.get("recent"));
      for (const [k,v] of pairs) db.set(k,v);
      db.set("recent", rows);
    },
  };
  function restart(precision = 0) {
    return createDeletedScripts({ dir: async () => dir, holding: async () => holding, local, idb, locks,
      precision, now: () => time, taken: async () => false, clock: async () => hooks.now ?? null });
  }
  const deleted = restart();
  const copies = createLeftCopies({ store: new Map(), dir: async () => dir, locks, hold: deleted.hold });
  const remove = async () => copies.remove(await copies.prepareRemoval((await copies.list())[0]));
  return { hooks, live, trash, db, raw, restart, deleted, remove, history };
}

for (const [label, words] of [["identical replacement", "first"], ["outside writer after final check", "other"]]) {
  test(label + " remains recoverable with its metadata", async () => {
    const m = setup();
    m.hooks.beforeMove = () => m.live.set(name, file(words));
    const item = await m.remove();
    assert.equal(await m.trash.get(item.id).text(), words);
    assert.ok(!m.live.has(name));
    assert.deepEqual(m.db.get("recent"), []);
    assert.equal(m.raw.has("draft:" + name), false);
    assert.equal(m.db.get("brollList:" + name), null);
    delete m.hooks.beforeMove;
    const recovery = m.restart();
    assert.equal((await recovery.list())[0].id, item.id);
    assert.equal(await recovery.restore(item.id), name);
    assert.equal(await m.live.get(name).text(), words);
    assert.deepEqual(m.db.get("recent"), [m.history]);
    assert.deepEqual(m.db.get("broll:" + name), { name: "link" });
    assert.equal(m.db.get("brollList:" + name), "shots");
    assert.equal(m.raw.get("draft:" + name), "draft");
    assert.equal(m.raw.get("tabDraft:abc:" + name), "words");
    assert.equal(m.raw.get("tabDraft:abc:other.md"), "leave");
    assert.deepEqual(await recovery.list(), []);
  });
}

test("a replacement and its own metadata survive deletion cleanup and restore", async () => {
  const m = setup();
  m.hooks.afterMove = () => {
    m.live.set(name, file("replacement"));
    m.raw.set("draft:" + name, "new draft");
    m.db.set("brollList:" + name, "new shots");
    m.db.set("recent", [{name, browser:true, at:456}]);
  };
  const item = await m.remove();
  delete m.hooks.afterMove;
  const restored = await m.restart().restore(item.id);
  assert.notEqual(restored, name);
  assert.equal(await m.live.get(name).text(), "replacement");
  assert.equal(await m.live.get(restored).text(), "first");
  assert.equal(m.raw.get("draft:" + name), "new draft");
  assert.equal(m.raw.get("draft:" + restored), "draft");
  assert.equal(m.db.get("brollList:" + name), "new shots");
  assert.equal(m.db.get("brollList:" + restored), "shots");
  assert.ok(m.db.get("recent").some(r => r.name === name && r.at === 456));
});

for (const reason of ["unsupported", "full", "failMove"]) {
  test(reason + " before move leaves the original intact", async () => {
    const m = setup();
    m.hooks[reason] = true;
    await assert.rejects(m.remove());
    assert.equal(await m.live.get(name).text(), "first");
    assert.equal(m.raw.get("draft:" + name), "draft");
    assert.equal(m.db.get("brollList:" + name), "shots");
    assert.deepEqual(await m.restart().list(), []);
  });
}

test("a crash just after moving and a full disk on restore leave a recoverable file", async () => {
  const m = setup();
  m.hooks.afterMove = () => { throw Error("crash"); };
  await m.remove().catch(() => {});
  delete m.hooks.afterMove;
  const [item] = await m.restart().list();
  assert.equal(await m.trash.get(item.id).text(), "first");
  m.hooks.full = true;
  await assert.rejects(m.restart().restore(item.id));
  assert.equal((await m.restart().list()).length, 1);
  m.hooks.full = false;
  const restored = await m.restart().restore(item.id);
  assert.equal(await m.live.get(restored).text(), "first");
  assert.equal(m.raw.get("draft:" + restored), "draft");
});

test("expiry uses only a held id and 30 trusted days, never a reused name or the device clock", async () => {
  const m = setup(), item = await m.remove();
  m.live.set(name, file("new"));
  const d = m.restart();
  for (const now of [null, time, time - RETENTION, time + RETENTION - 1]) {
    m.hooks.now = now;
    await d.expire();
    assert.ok(m.trash.has(item.id));
  }
  m.hooks.now = time + RETENTION;
  m.hooks.full = true;
  await d.expire().catch(() => {});
  assert.ok(m.trash.has(item.id));
  m.hooks.full = false;
  await d.expire();
  assert.ok(!m.trash.has(item.id));
  assert.equal(await m.live.get(name).text(), "new");
});

test("an offline, cached or skewed date never advances expiry", async () => {
  const reply = (date, age) => async () => new Response(null, {headers:{date:new Date(date).toUTCString(),age}});
  assert.equal(await trustedTime(reply(time, "0"), time), time);
  assert.equal(await trustedTime(reply(time, "1"), time), null);
  assert.equal(await trustedTime(reply(time, "0"), time + RETENTION), null);
  assert.equal(await trustedTime(async () => { throw Error("offline"); }, time), null);
});

test("later writes to the old keys survive even before a replacement file appears", async () => {
  const m = setup();
  m.hooks.beforeMove = () => {
    m.raw.set("draft:" + name, "new draft");
    m.db.set("broll:" + name, { name: "new link" });
    m.db.set("brollList:" + name, "new list");
    m.db.set("recent", [{ name, at: 777, browser: true }]);
  };
  const item = await m.remove();
  delete m.hooks.beforeMove;
  assert.equal(m.raw.get("draft:" + name), "new draft");
  assert.deepEqual(m.db.get("broll:" + name), { name: "new link" });
  assert.equal(m.db.get("brollList:" + name), "new list");
  assert.equal(m.db.get("recent")[0].at, 777);
  const restored = await m.restart().restore(item.id);
  assert.notEqual(restored, name);
  assert.equal(m.db.get("brollList:" + restored), "shots");
});

test("an interrupted restore before or after move always leaves a complete copy", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.failMove = true;
  await assert.rejects(m.restart().restore(item.id));
  assert.equal((await m.restart().list())[0].id, item.id);
  assert.equal(await m.trash.get(item.id).text(), "first");
  m.hooks.failMove = false;
  m.hooks.afterMove = () => { throw Error("tab closed"); };
  await assert.rejects(m.restart().restore(item.id));
  assert.deepEqual(await m.restart().list(), []);
  const [[restored, file]] = m.live;
  assert.equal(await file.text(), "first");
  assert.equal(m.db.get("brollList:" + restored), "shots");
  assert.equal(m.raw.get("draft:" + restored), "draft");
});

test("the HTTP date has only second precision so it cannot start the timer early", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.now = time;
  await m.restart(1000).expire();
  m.hooks.now = time + RETENTION;
  await m.restart(1000).expire();
  assert.ok(m.trash.has(item.id));
  m.hooks.now += 1000;
  await m.restart(1000).expire();
  assert.ok(!m.trash.has(item.id));
});

test("if a move finishes before reporting an error, the row can still offer Undo", async () => {
  const m = setup();
  m.hooks.afterMove = () => { throw Error("move response lost"); };
  const removed = await m.remove();
  assert.equal(removed.id, (await m.restart().list())[0].id);
});

test("a private file with a missing record can be restored but never expires", async () => {
  const m = setup(), item = await m.remove();
  m.db.delete("deletedScript:" + item.id);
  const recovery = m.restart();
  assert.equal((await recovery.list())[0]?.id, item.id);
  m.hooks.now = time;
  await recovery.expire();
  m.hooks.now += 2 * RETENTION;
  await recovery.expire();
  assert.ok(m.trash.has(item.id));
  const recovered = await recovery.restore(item.id);
  assert.match(recovered, /\.md$/);
  assert.equal(await m.live.get(recovered).text(), "first");
});

test("reusing a name and deleting it again gives each file its own deadline", async () => {
  const m = setup(), first = await m.remove();
  m.hooks.now = time;
  await m.deleted.expire();
  m.live.set(name, file("two"));
  const second = await m.remove();
  m.hooks.now = time + RETENTION;
  await m.restart().expire();
  assert.ok(!m.trash.has(first.id));
  assert.equal(await m.trash.get(second.id).text(), "two");
  assert.equal((await m.restart().list()).length, 1);
});

test("a quota error midway through writing drafts leaves room for a retry under the same name", async () => {
  const m = setup(), item = await m.remove();
  m.hooks.partial = "tabDraft:abc:" + name;
  await assert.rejects(m.restart().restore(item.id));
  assert.ok(m.trash.has(item.id));
  assert.equal(m.raw.has("draft:" + name), false);
  delete m.hooks.partial;
  assert.equal(await m.restart().restore(item.id), name);
});

test("starting one item's clock cannot expire other files on the Delete click", async () => {
  const m = setup(), first = await m.remove();
  m.hooks.now = time;
  await m.deleted.expire();
  m.live.set(name, file("two"));
  const second = await m.remove();
  m.hooks.now += RETENTION;
  await m.deleted.expire(second.id);
  assert.ok(m.trash.has(first.id));
  assert.equal(m.db.get("deletedScript:" + second.id).since, m.hooks.now);
});
