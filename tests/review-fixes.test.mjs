import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Small fixes from the code review of 2026-11-15 (TOOLS-315). Facts the Worker and the tab both need are written once,
// in a small public module both import, so a change can't reach one side only.
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("shared facts: the pairing's keys, its idle life and the no-asks answer come from public/agent-link.js", async () => {
  const link = await import("../public/agent-link.js");
  const mcp = await import("../worker/mcp.js");
  assert.equal(link.PAIR_IDLE_MS, 60 * 24 * 60 * 60 * 1000, "a pairing ends after 60 days without use");
  assert.equal(mcp.NO_ASKS, link.NO_ASKS);
  for (const f of ["public/app.js", "worker/mcp.js", "worker/index.js", "worker/relay.js"]) {
    assert.ok(!src(f).includes("No asks yet."), `${f} writes the no-asks answer itself`);
    assert.ok(!/sp1\\?\./.test(src(f)), `${f} writes the key's shape itself`);
    assert.match(src(f), /from "(\.\/|\.\.\/public\/)agent-link\.js"/, `${f} imports agent-link.js`);
  }
});

test("pairing keys: one id, a separate secret for the tab and for the agent; only well-formed keys parse", async () => {
  const link = await import("../public/agent-link.js");
  const p = link.newPairing();
  for (const key of [p.agentKey, p.tabKey]) {
    assert.match(key, /^sp1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    assert.ok(link.PAIR_KEY_RE.test(key));
    assert.equal(link.parsePairKey(key).id, p.id);
  }
  assert.notEqual(p.agentKey, p.tabKey, "the tab's secret is not the agent's");
  assert.notEqual(link.newPairing().id, p.id);
  const other = link.tabKeyFor(p.id);
  assert.equal(link.parsePairKey(other).id, p.id);
  assert.notEqual(other, p.tabKey, "each tab key is new");
  assert.equal(link.pairKey(p.id, link.parsePairKey(p.agentKey).secret), p.agentKey);
  for (const bad of ["", null, undefined, 42, "sp1", `sp2.${p.id}.${"A".repeat(43)}`, `sp1.${p.id}.${"A".repeat(42)}`, `sp1.${p.id}x.${"A".repeat(43)}`, `${p.agentKey} `, `${p.agentKey}\n`, `se2-abcdefgh-${"A".repeat(43)}`, "A".repeat(43), `sp1.${p.id}.${"A".repeat(42)}=`]) {
    assert.equal(link.parsePairKey(bad), null, JSON.stringify(bad));
  }
  assert.equal(await link.sha256hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("pairing link: #pair=<agent key> gives the key, with the agent's name when the link has one; anything else gives nothing", async () => {
  const link = await import("../public/agent-link.js");
  const { agentKey } = link.newPairing();
  assert.deepEqual(link.readPairLink(`#pair=${agentKey}`), { key: agentKey, name: "" });
  assert.deepEqual(link.readPairLink(`#pair=${agentKey}&agent=Claude%20Code`), { key: agentKey, name: "Claude Code" });
  assert.deepEqual(link.readPairLink(`#pair=${agentKey}&agent=%E0%A4%A`), { key: agentKey, name: "" }, "a broken name is no name");
  assert.equal(link.readPairLink(`#pair=${agentKey}&agent=${"x".repeat(100)}`).name.length, 60, "a name is cut to 60 characters");
  for (const bad of ["", "#", `#pair=`, `#pair=${agentKey}x`, `#pair=${agentKey}&x=1`, `#pair=${agentKey}&agent=a&x=1`, `#room=${agentKey}`, `#pair=se2-abcdefgh-${"A".repeat(43)}`, null, undefined]) {
    assert.equal(link.readPairLink(bad), null, JSON.stringify(bad));
  }
});

test("shared facts: the Worker takes the room id, key and protocol from the tab's room files", async () => {
  const link = await import("../public/together/link.js");
  const tabRoom = await import("../public/together/room.js");
  const workerRoom = await import("../worker/room.js");
  assert.equal(workerRoom.PROTOCOL, tabRoom.PROTOCOL);
  assert.ok(!src("worker/room.js").includes('"script-editor-room"'), "worker/room.js writes the protocol itself");
  assert.ok(!/const (ROOM|KEY)_RE =/.test(src("worker/index.js")), "worker/index.js writes the room id or key pattern itself");
  assert.match(src("worker/index.js"), /import \{[^}]*\bROOM_RE\b[^}]*\bKEY_RE\b[^}]*\} from "\.\.\/public\/together\/link\.js"/);
  assert.ok(link.ROOM_RE.test("a".repeat(22)) && link.KEY_RE.test("b".repeat(43)));
});

test("one HTML escape: doc.js's escHtml, used by app.js and broll.js (no copy of their own)", async () => {
  const doc = await import("../public/doc.js");
  assert.equal(doc.escHtml(`<a href="x">Tom & 'Jo'</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jo&#39;&lt;/a&gt;");
  assert.equal(doc.escHtml(null), "");
  assert.equal(doc.escHtml(7), "7");
  for (const f of ["public/app.js", "public/broll.js"]) assert.ok(!/replace\(\/\[&<>"'\]\/g/.test(src(f)), `${f} has its own HTML escape`);
});

test("no dead code: broll.js has no export that only the tests use", async () => {
  const broll = await import("../public/broll.js");
  assert.equal("applyBrollChanges" in broll, false, "applyBrollChanges: the app uses applyBrollChangesReport");
});

test("module names: the app's modules import each other under their own names, not one letter", () => {
  for (const f of ["public/app.js", "public/changes.js", "public/together-adapter.js", "public/broll-app.js", "public/saving.js"]) {
    const one = [...src(f).matchAll(/import \* as ([A-Za-z_$]+) from/g)].map((m) => m[1]).filter((n) => n.length === 1);
    assert.deepEqual(one, [], `${f} imports a module under a one-letter name`);
  }
});

test("left-behind copies: app.js gives them the browser's Web Locks (a stand-in in the tab without them), holds the open browser script, and saves with the name held", () => {
  const app = src("public/app.js");
  const call = app.match(/const copies = watchBrowserScripts\(createLeftCopies\(\{[^}]*\}\)\)/)?.[0] ?? "";
  assert.match(call, /locks: navigator\.locks \?\? tabLocks\(\)/, "the real lock manager, or one tab's stand-in: never no lock");
  assert.match(app, /const holdOpen = \(\) => copies\.open\(\[\.\.\.\(state\.inBrowser && state\.handle \? \[state\.name\] : \[\]\), \.\.\.asides\.filter\(\(s\) => s\.browser && !s\.gone\)\.map\(\(s\) => s\.handle\.name\)\]\);/, "only a script being removed releases its hold");
  const body = (name) => app.slice(app.indexOf(name), app.indexOf("\n}\n", app.indexOf(name)));
  assert.match(body("function loadText("), /saving\.open\([^\n]*\n\s*const freed = holdOpen\(\);/, "a script that opens is held (or the last one let go) at once");
  assert.match(body("async function followTitle("), /state\.name = name; holdOpen\(\); renderTop\(\);/, "a renamed script is held under its new name");
  assert.match(app, /placed\(handle, \{ was = null, words, browser = false \}\) \{\s*remember\(handle, browser\)\.catch\(\(\) => \{\}\);[^}]*const freed = holdOpen\(\);[^}]*Promise\.all\(\[freed, forget\(was\)\.catch\(\(\) => \{\}\)\]\)\.then\(\(\) => copies\.afterMove\(was\.name, words\)\)/s, "a moved script is let go before its copy is cleaned, with the copy's words as this tab knew them");
  assert.match(body("function loadText("), /if \(unused\) freed\.then\(\(\) => copies\.discard\(unused\.name, unused\.words\)\)/, "a new script left as it came is let go before it is discarded, with the words it came with");
  assert.match(app, /held: \(name, fn\) => copies\.saving\(name, fn\),/, "every save holds its script's name");
});
