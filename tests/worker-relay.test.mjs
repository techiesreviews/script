import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import "./fixtures/cloudflare-workers.mjs";
import { fakeCtx } from "./helpers.mjs";


/* ---------- Stand-ins for the Workers runtime ---------- */
class FakeSocket {
  constructor() { this.sent = []; this.closed = false; this.accepted = false; }
  accept() { this.accepted = true; }
  send(text) { if (this.closed) throw new Error("closed"); this.sent.push(typeof text === "string" ? JSON.parse(text) : text); }
  close(code = 1000, reason = "") { if (this.closed) return; this.closed = true; this.code = code; this.reason = reason; }
}
const pairs = [];
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); pairs.push(this); } };
const lastServer = () => pairs.at(-1)[1];
globalThis.WebSocketRequestResponsePair = class { constructor(request, response) { Object.assign(this, { request, response }); } };
// Node's Response refuses status 101; the Workers runtime allows it with a socket.
const BaseResponse = globalThis.Response;
globalThis.Response = class extends BaseResponse {
  constructor(body, init = {}) {
    if (init?.status !== 101) { super(body, init); return; }
    super(null, { ...init, status: 200 });
    Object.defineProperty(this, "status", { value: 101 });
    this.socket = init.webSocket;
  }
};

const { default: worker } = await import("../worker/index.js");
const { Relay, ALARM_SLACK_MS } = await import("../worker/relay.js");
const { newPairing, PAIR_IDLE_MS } = await import("../public/agent-link.js");

const sha = (s) => createHash("sha256").update(s).digest("hex");
const HOUR = 3600_000, DAY = 24 * HOUR;
// One pairing for the relay tests: the relay only ever sees the hashes of its two keys.
const P = newPairing();
const TH = sha(P.tabKey), AH = sha(P.agentKey);
const secretOf = (key) => key.split(".")[2];

function relayWith(now) {
  const ctx = fakeCtx();
  const relay = new Relay(ctx, {});
  relay.now = () => now.t;
  // A tab connects with the hashes of its pairing's two keys (null sends none); returns the relay's side of its
  // socket (a refused one is accepted only to say why, and not kept by ctx).
  const tab = async (tabHash = TH, agentHash = AH) => {
    const headers = new Headers({ Upgrade: "websocket" });
    if (tabHash != null) headers.set("X-Pair-Tab", tabHash);
    if (agentHash != null) headers.set("X-Pair-Agent", agentHash);
    const res = await relay.fetch(new Request("https://relay/tab", { headers }));
    assert.equal(res.status, 101);
    assert.equal(res.headers.get("Sec-WebSocket-Protocol"), "script-editor");
    return lastServer();
  };
  return { ctx, relay, tab };
}
const T0 = Date.UTC(2026, 11, 10, 20);
const settle = () => new Promise((r) => setImmediate(r));

/* ---------- The relay object's pairing ---------- */
test("relay: the first tab makes the pairing from the keys' hashes, with a 60-day idle life and an alarm just after", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  const ws = await tab();
  assert.deepEqual(ws.tags, ["tab"]);
  assert.deepEqual(ws.sent[0], { type: "ready", createdAt: T0, expiresAt: T0 + PAIR_IDLE_MS });
  assert.deepEqual(ctx.storage.data.get("meta"), { tabHash: TH, agentHash: AH, createdAt: T0, usedAt: T0, expiresAt: T0 + PAIR_IDLE_MS, agent: null });
  assert.equal(ctx.alarm, T0 + PAIR_IDLE_MS + ALARM_SLACK_MS);
  const stored = JSON.stringify([...ctx.storage.data]);
  assert.ok(!stored.includes(secretOf(P.tabKey)) && !stored.includes(secretOf(P.agentKey)), "no key is stored, only hashes");
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "ok" });
  assert.deepEqual(await relay.op({ op: "auth", key: TH }), { status: "unauthorized" }, "the tab's half is not the agent's");
  assert.deepEqual(await relay.op({ op: "auth" }), { status: "unauthorized" });
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "ok", expiresAt: T0 + PAIR_IDLE_MS });
});

test("relay: a pairing used every day keeps working after a 9-hour gap, after reloads and past 60 days", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  await tab();
  now.t = T0 + 9 * HOUR;
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "ok" }, "9 hours later the agent still gets in");
  assert.equal((await tab()).sent[0].type, "ready", "a reload 9 hours later is welcomed back");
  for (let day = 1; day <= 90; day++) {
    now.t = T0 + day * DAY;
    const ws = await tab();
    assert.equal(ws.sent[0]?.type, "ready", `day ${day}`);
  }
  assert.equal(ctx.storage.data.get("meta").expiresAt, T0 + 90 * DAY + PAIR_IDLE_MS);
  assert.equal(ctx.alarm, T0 + 90 * DAY + PAIR_IDLE_MS + ALARM_SLACK_MS);
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "ok" });
});

test("relay: the tab extends the life at most once an hour; the agent's use does not extend it", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  await tab();
  const puts = ctx.puts;
  now.t = T0 + 30 * 60_000;
  await tab();
  assert.equal(ctx.puts, puts, "a reload within the hour writes nothing");
  assert.equal(ctx.storage.data.get("meta").expiresAt, T0 + PAIR_IDLE_MS);
  now.t = T0 + 2 * HOUR;
  const ws = await tab();
  assert.equal(ctx.storage.data.get("meta").expiresAt, T0 + 2 * HOUR + PAIR_IDLE_MS);
  assert.equal(ws.sent[0].expiresAt, T0 + 2 * HOUR + PAIR_IDLE_MS);
  now.t = T0 + 5 * HOUR;
  await relay.op({ op: "auth", key: AH });
  await relay.op({ op: "check", key: AH });
  await relay.op({ op: "agent", name: "fleet", version: "1", key: AH });
  const meta = ctx.storage.data.get("meta");
  assert.equal(meta.expiresAt, T0 + 2 * HOUR + PAIR_IDLE_MS, "a leaked agent key alone cannot keep a pairing alive");
  assert.deepEqual(meta.agent, { name: "fleet", version: "1" });
  assert.equal(ctx.alarm, meta.expiresAt + ALARM_SLACK_MS);
});

test("relay: a tab that stays open keeps its pairing; the alarm extends it instead of ending it", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  const ws = await tab();
  const due = T0 + PAIR_IDLE_MS + ALARM_SLACK_MS;
  now.t = due - 10;
  await relay.alarm();
  assert.equal(ctx.alarm, due, "early: set again");
  now.t = due;
  await relay.alarm();
  assert.equal(ws.closed, false);
  assert.equal(ctx.storage.data.get("meta").expiresAt, due + PAIR_IDLE_MS);
  assert.equal(ctx.alarm, due + PAIR_IDLE_MS + ALARM_SLACK_MS);
});

test("relay: after 60 days without the tab the pairing ends; only a note that it expired stays, and its keys cannot bring it back", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  const ws = await tab();
  ws.close(1000, "bye");
  now.t = T0 + PAIR_IDLE_MS;
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "unauthorized", expired: true }, "past expiresAt: refused before the alarm");
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "unauthorized", expired: true }, "the check says it expired, before the alarm too");
  assert.deepEqual(await relay.op({ op: "check", key: sha("someone else") }), { status: "unauthorized" }, "another key hears nothing more");
  now.t = T0 + PAIR_IDLE_MS + ALARM_SLACK_MS;
  await relay.alarm();
  assert.deepEqual([...ctx.storage.data.keys()], ["gone"]);
  assert.deepEqual(ctx.storage.data.get("gone"), { reason: "expired", agentHash: AH });
  assert.equal(ctx.alarm, null);
  const again = await tab();
  assert.deepEqual([again.accepted, again.tags, again.code, again.reason], [true, undefined, 4003, "expired"]);
  assert.equal(ctx.storage.data.has("meta"), false, "an old pair of keys does not make a new pairing");
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "unauthorized", expired: true }, "expired is not blocked: the bridge may pair again");
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "unauthorized", expired: true });
  assert.deepEqual(await relay.op({ op: "check", key: sha("someone else") }), { status: "unauthorized" }, "only the pairing's own agent hears why");
});

test("relay: a pairing no tab has started yet is pending, so a bridge waits instead of opening link after link", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "unauthorized", pending: true });
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "unauthorized", pending: true });
  assert.equal(ctx.storage.data.size, 0, "a check stores nothing");
  await tab();
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "ok", expiresAt: T0 + PAIR_IDLE_MS }, "the tab took it: the check answers");
  assert.deepEqual(await relay.op({ op: "check", key: sha("someone else") }), { status: "unauthorized" }, "another key is only refused");
});

test("relay: a pairing past its time before its alarm is ended by the next tab that comes", async () => {
  const now = { t: T0 };
  const { ctx, tab } = relayWith(now);
  (await tab()).close(1000, "bye");
  now.t = T0 + PAIR_IDLE_MS + 1;
  const ws = await tab();
  assert.deepEqual([ws.code, ws.reason], [4003, "expired"]);
  assert.deepEqual(ctx.storage.data.get("gone"), { reason: "expired", agentHash: AH });
  assert.equal(ctx.storage.data.has("meta"), false);
});

test("relay: Disconnect ends the pairing at once, for good: what waits is refused, the agent hears it was disconnected", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  const ws = await tab();
  await relay.op({ op: "agent", name: "claude-code", version: "2", key: AH });
  const waiting = relay.op({ op: "call", tool: "get_script", args: {}, key: AH, timeout: 30_000 });
  await settle();
  assert.equal(ws.sent.at(-1).type, "call");
  await relay.webSocketMessage(ws, JSON.stringify({ type: "revoke" }));
  assert.deepEqual(await waiting, { status: "unauthorized" });
  assert.deepEqual([ws.code, ws.reason], [4003, "revoked"]);
  assert.deepEqual([...ctx.storage.data.keys()], ["gone"]);
  assert.deepEqual(ctx.storage.data.get("gone"), { reason: "revoked", agentHash: AH });
  assert.equal(ctx.alarm, null);
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "unauthorized", blocked: true });
  assert.deepEqual(await relay.op({ op: "check", key: AH }), { status: "unauthorized", blocked: true });
  assert.deepEqual(await relay.op({ op: "auth", key: sha("someone else") }), { status: "unauthorized" }, "only the pairing's own agent hears why");
  // The old keys cannot be used again, months later too.
  now.t = T0 + 400 * DAY;
  const again = await tab();
  assert.deepEqual([again.code, again.reason], [4003, "revoked"]);
  assert.deepEqual([...ctx.storage.data.keys()], ["gone"], "a replayed pair of keys makes nothing");
  await relay.alarm();
  assert.deepEqual(ctx.storage.data.get("gone"), { reason: "revoked", agentHash: AH }, "a stray alarm keeps the note");
});

test("relay: a revoke with no pairing writes nothing and keeps an existing note", async () => {
  const now = { t: T0 };
  const { ctx, relay } = relayWith(now);
  const ws = new FakeSocket();
  ctx.acceptWebSocket(ws, ["tab"]);
  await relay.webSocketMessage(ws, JSON.stringify({ type: "revoke" }));
  assert.equal(ctx.storage.data.size, 0);
  ctx.storage.data.set("gone", { reason: "expired", agentHash: AH });
  const ws2 = new FakeSocket();
  ctx.acceptWebSocket(ws2, ["tab"]);
  await relay.webSocketMessage(ws2, JSON.stringify({ type: "revoke" }));
  assert.deepEqual(ctx.storage.data.get("gone"), { reason: "expired", agentHash: AH });
});

test("relay: a tab with the wrong half, or without one, is refused as invalid and changes nothing", async () => {
  const now = { t: T0 };
  const { ctx, relay, tab } = relayWith(now);
  for (const [t, a] of [[null, AH], [TH, null], ["short", AH], [TH, "Z".repeat(64)], [null, null]]) {
    const ws = await tab(t, a);
    assert.deepEqual([ws.code, ws.reason], [4003, "invalid"], `${t} ${a}`);
  }
  assert.equal(ctx.storage.data.size, 0, "no pairing made");
  const first = await tab();
  for (const [t, a] of [[sha("another tab"), AH], [TH, sha("another agent")]]) {
    const ws = await tab(t, a);
    assert.deepEqual([ws.code, ws.reason, ws.tags], [4003, "invalid", undefined]);
  }
  assert.equal(first.closed, false, "a refused tab does not push the real one out");
  assert.equal(ctx.getWebSockets("tab").length, 1);
  assert.deepEqual(ctx.storage.data.get("meta").tabHash, TH);
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "ok" });
});

test("relay: only the newest tab receives calls; the older one hears 4001", async () => {
  const now = { t: T0 };
  const { relay, tab } = relayWith(now);
  const a = await tab();
  const b = await tab();
  assert.deepEqual([a.code, b.closed], [4001, false]);
  const waiting = relay.op({ op: "call", tool: "get_script", args: {}, key: AH, timeout: 5_000 });
  await settle();
  const call = b.sent.at(-1);
  assert.equal(call.type, "call");
  await relay.webSocketMessage(b, JSON.stringify({ type: "result", id: call.id, result: { ok: 1 } }));
  assert.deepEqual(await waiting, { status: "ok", result: { ok: 1 }, error: undefined });
});

test("relay: a dropped tab releases concurrent calls and an image without waiting for their timers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { relay, tab } = relayWith({ t: T0 });
  const ws = await tab();
  const call = () => relay.op({ op: "call", tool: "get_script", key: AH });
  const waiting = [call(), call(), relay.image({ code: "test", type: "image/png", bytes: new Uint8Array([1]) })];
  await settle();
  assert.ok(ws.sent.at(-1) instanceof ArrayBuffer);
  assert.equal(relay.pending.size, 3);
  await relay.webSocketClose(ws, 1006);
  assert.equal(relay.pending.size, 0);
  assert.deepEqual(await Promise.all(waiting), waiting.map(() => ({ status: "no-tab" })));
  assert.deepEqual(await call(), { status: "no-tab" });
  assert.deepEqual(await relay.op({ op: "auth", key: AH }), { status: "ok" });
});

test("relay: a socket error closes the tab and releases calls and images without a close event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { relay, tab } = relayWith({ t: T0 });
  const ws = await tab();
  const waiting = relay.op({ op: "call", tool: "get_script", key: AH });
  const image = relay.image({ code: "test", type: "image/png", bytes: new Uint8Array([1]) });
  await settle();
  assert.equal(relay.pending.size, 2);
  await relay.webSocketError(ws);
  assert.equal(ws.closed, true);
  assert.equal(relay.pending.size, 0);
  assert.deepEqual(await waiting, { status: "no-tab" });
  assert.deepEqual(await image, { status: "no-tab" });
  await relay.webSocketClose(ws, 1006);
});

for (const event of ["webSocketClose", "webSocketError"]) {
  test(`relay: a late ${event} releases only the old tab's calls and leaves replacement replies and timeouts alone`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { relay, tab } = relayWith({ t: T0 });
    const old = await tab();
    const call = () => relay.op({ op: "call", tool: "get_script", key: AH, timeout: 1000 });
    const dropped = call();
    await settle();
    const oldId = old.sent.at(-1).id;
    const current = await tab();
    const delayed = call(), silent = call();
    await settle();
    assert.equal(relay.pending.size, 3);
    await relay[event](old, 4001);
    assert.equal(relay.pending.size, 2);
    assert.deepEqual(await dropped, { status: "no-tab" });
    await relay.webSocketMessage(old, JSON.stringify({ type: "result", id: oldId, result: "late" }));
    t.mock.timers.tick(999);
    assert.equal(relay.pending.size, 2);
    const calls = current.sent.filter(m => m.type === "call");
    assert.equal(calls.length, 2);
    await relay.webSocketMessage(current, JSON.stringify({ type: "result", id: calls[0].id, result: "received" }));
    assert.equal((await delayed).result, "received");
    t.mock.timers.tick(1);
    assert.deepEqual(await silent, { status: "timeout" });
    assert.equal(relay.pending.size, 0);
  });
}

test("relay: the agent's name is sent to a tab that comes back", async () => {
  const now = { t: T0 };
  const { relay, tab } = relayWith(now);
  await tab();
  await relay.op({ op: "agent", name: "fleet", version: "1", key: AH });
  const ws = await tab();
  assert.deepEqual(ws.sent.map((m) => m.type), ["ready", "agent"]);
  assert.deepEqual(ws.sent[1], { type: "agent", name: "fleet", version: "1" });
});

test("relay: a note from the 8-hour tokens is erased at its alarm or when touched, leaving nothing behind", async () => {
  const now = { t: T0 };
  const old = relayWith(now);
  old.ctx.storage.data.set("meta", { createdAt: T0 - 9 * HOUR, expiresAt: T0 - HOUR, revoked: false, agent: null });
  old.ctx.alarm = T0 - HOUR + ALARM_SLACK_MS;
  await old.relay.alarm();
  assert.equal(old.ctx.storage.data.size, 0);
  assert.equal(old.ctx.alarm, null);
  const touched = relayWith(now);
  touched.ctx.storage.data.set("meta", { createdAt: T0 - HOUR, expiresAt: T0 + 7 * HOUR, revoked: false, agent: null });
  assert.deepEqual(await touched.relay.op({ op: "auth", key: AH }), { status: "unauthorized", pending: true }, "nothing is left, as if no tab started it");
  assert.equal(touched.ctx.storage.data.size, 0);
});

/* ---------- The Worker's routes ---------- */
function relayEnv(answer = () => ({ status: "ok" })) {
  const calls = { idFromName: [], fetch: [], op: [] };
  const env = {
    RELAY: {
      idFromName: (name) => { calls.idFromName.push(name); return { name }; },
      get: (id) => ({
        fetch: async (url, init) => { calls.fetch.push({ id, url, init }); return new Response("to the relay"); },
        op: async (m) => { calls.op.push({ id, ...m }); return answer(m); },
      }),
    },
  };
  return { env, calls };
}
const SITE = "https://script.techies.tools";
const relayRequest = (protocols, origin) => {
  const headers = new Headers({ Upgrade: "websocket", "Sec-WebSocket-Protocol": ["script-editor", ...protocols].join(", ") });
  if (origin) headers.set("Origin", origin);
  return new Request(`${SITE}/api/relay`, { headers });
};

test("worker /api/relay: the two halves of one pairing reach its relay as hashes only", async () => {
  const { env, calls } = relayEnv();
  const res = await worker.fetch(relayRequest([`t.${P.tabKey}`, `a.${P.agentKey}`], SITE), env);
  assert.equal(await res.text(), "to the relay");
  assert.deepEqual(calls.idFromName, [sha(P.id)]);
  assert.deepEqual(calls.fetch[0].init.headers, { Upgrade: "websocket", "X-Pair-Tab": TH, "X-Pair-Agent": AH });
  assert.ok(!JSON.stringify(calls).includes(secretOf(P.agentKey)) && !JSON.stringify(calls).includes(secretOf(P.tabKey)));
});

test("worker /api/relay: a missing, malformed, mixed or 8-hour key gets 401 and no relay object is touched", async () => {
  const other = newPairing();
  const cases = [
    [`t.${P.tabKey}`],
    [`a.${P.agentKey}`],
    [`t.${P.tabKey}`, `a.${other.agentKey}`],
    [`t.se2-mh5k2x0g-${"A".repeat(43)}`, `a.${P.agentKey}`],
    [`t.${"A".repeat(43)}`, `a.${"A".repeat(43)}`],
    [`t.${P.tabKey}x`, `a.${P.agentKey}`],
  ];
  for (const protocols of cases) {
    const { env, calls } = relayEnv();
    assert.equal((await worker.fetch(relayRequest(protocols), env)).status, 401, protocols.join(" "));
    assert.deepEqual([calls.idFromName.length, calls.fetch.length], [0, 0]);
  }
  const { env, calls } = relayEnv();
  assert.equal((await worker.fetch(relayRequest([`t.${P.tabKey}`, `a.${P.agentKey}`], "https://evil.example"), env)).status, 403);
  assert.equal(calls.idFromName.length, 0);
});

test("worker /api/agent-token: no longer hands out keys; it is the agent's check that its pairing still holds", async () => {
  const req = (auth, { method = "POST", origin } = {}) => {
    const headers = {};
    if (auth) headers.Authorization = auth;
    if (origin) headers.Origin = origin;
    return new Request(`${SITE}/api/agent-token`, { method, headers });
  };
  // Without a key: nothing, and no relay object is touched.
  for (const [request, status] of [[req(), 401], [req("Bearer se2-mh5k2x0g-" + "A".repeat(43)), 401], [req(`Bearer ${"A".repeat(43)}`), 401], [req(`Bearer ${P.agentKey}`, { method: "GET" }), 405], [req(`Bearer ${P.agentKey}`, { origin: "https://evil.example" }), 403]]) {
    const { env, calls } = relayEnv();
    const res = await worker.fetch(request, env);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.equal(calls.idFromName.length, 0);
    assert.equal((await res.text()).includes("sp1"), false, "no key is ever handed out");
    if (status === 405) assert.equal(res.headers.get("Allow"), "POST");
  }
  // With the agent's key: the relay answers for its pairing.
  const ok = relayEnv(() => ({ status: "ok", expiresAt: T0 + PAIR_IDLE_MS }));
  const res = await worker.fetch(req(`Bearer ${P.agentKey}`), ok.env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { ok: true, expiresAt: T0 + PAIR_IDLE_MS });
  assert.deepEqual(ok.calls.idFromName, [sha(P.id)]);
  assert.deepEqual(ok.calls.op.map((o) => [o.op, o.key]), [["check", AH]]);
  const blocked = relayEnv(() => ({ status: "unauthorized", blocked: true }));
  const off = await worker.fetch(req(`Bearer ${P.agentKey}`, { origin: SITE }), blocked.env);
  assert.equal(off.status, 401);
  const offBody = await off.json();
  assert.equal(offBody.blocked, true);
  assert.match(offBody.error, /disconnected/);
  const gone = relayEnv(() => ({ status: "unauthorized" }));
  const plain = await worker.fetch(req(`Bearer ${P.agentKey}`), gone.env);
  assert.equal(plain.status, 401);
  assert.deepEqual(Object.keys(await plain.json()), ["error"], "a key that is not the pairing's hears no reason");
  // Ended by its time: pair again. Not started by a tab yet: wait.
  for (const [answer, flag, words] of [[{ expired: true }, "expired", /expired/], [{ pending: true }, "pending", /Waiting for the script editor tab/]]) {
    const { env } = relayEnv(() => ({ status: "unauthorized", ...answer }));
    const res = await worker.fetch(req(`Bearer ${P.agentKey}`), env);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body[flag], true);
    assert.equal(body.blocked, undefined);
    assert.match(body.error, words);
  }
});

test("worker /mcp: an 8-hour token gets 401 without touching a relay; a pairing's agent key reaches its relay as a hash", async () => {
  const mcp = (token) => new Request(`${SITE}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const old = relayEnv();
  const res = await worker.fetch(mcp(`se2-mh5k2x0g-${"A".repeat(43)}`), old.env);
  assert.equal(res.status, 401);
  assert.equal(old.calls.idFromName.length, 0);
  const good = relayEnv();
  assert.equal((await worker.fetch(mcp(P.agentKey), good.env)).status, 200);
  assert.deepEqual(good.calls.idFromName, [sha(P.id)]);
  assert.deepEqual(good.calls.op.map((o) => [o.op, o.key]), [["auth", AH]]);
});

/* ---------- Pictures from the agent (step K) ---------- */
const IMAGE_URL = `https://script.techies.tools/mcp/images/${"a".repeat(64)}/${"b".repeat(22)}`;
function imageEnv(answer) {
  const seen = [];
  return { seen, env: { RELAY: { idFromName: (n) => `id:${n}`, get: (id) => ({ image: async (m) => { seen.push({ id, ...m }); return typeof answer === "function" ? answer(m) : answer; } }) } } };
}
const putImage = (env, { body = new Uint8Array([1, 2, 3]), type = "image/png", method = "PUT", url = IMAGE_URL, headers = {} } = {}) =>
  worker.fetch(new Request(url, { method, headers: { "Content-Type": type, ...headers }, body: method === "GET" ? undefined : body }), env);

test("worker: a picture's upload address passes the bytes to the relay and answers for it", async () => {
  const ok = imageEnv({ status: "ok", result: { imageId: "b".repeat(22), width: 960, height: 600 } });
  const res = await putImage(ok.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { imageId: "b".repeat(22), width: 960, height: 600 });
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(ok.seen[0].id, `id:${"a".repeat(64)}`);
  assert.equal(ok.seen[0].code, "b".repeat(22));
  assert.equal(ok.seen[0].type, "image/png");
  assert.deepEqual([...new Uint8Array(ok.seen[0].bytes)], [1, 2, 3]);
  for (const [answer, status] of [[{ status: "ok", error: "bad" }, 400], [{ status: "no-tab" }, 409], [{ status: "timeout" }, 504], [{ status: "unauthorized" }, 401]]) {
    const r = await putImage(imageEnv(answer).env);
    assert.equal(r.status, status, JSON.stringify(answer));
    assert.equal(r.headers.get("X-Robots-Tag"), "noindex");
  }
  const none = imageEnv({ status: "ok", result: {} });
  assert.equal((await putImage(none.env, { method: "GET" })).status, 405);
  assert.equal((await putImage(none.env, { type: "image/gif" })).status, 415);
  assert.equal((await putImage(none.env, { headers: { "Content-Length": String(6 * 1024 * 1024 + 1) } })).status, 413);
  assert.equal((await putImage(none.env, { body: new Uint8Array(6 * 1024 * 1024 + 1) })).status, 413);
  assert.equal((await putImage(none.env, { body: new Uint8Array(0) })).status, 400);
  // A body in several chunks without Content-Length is counted across them and stopped.
  let cancelled = false, sent = 0;
  const stream = new ReadableStream({
    pull(c) { if (sent++ < 3) c.enqueue(new Uint8Array(2.5 * 1024 * 1024)); else c.close(); },
    cancel() { cancelled = true; },
  });
  const chunked = await worker.fetch(new Request(IMAGE_URL, { method: "PUT", headers: { "Content-Type": "image/png" }, body: stream, duplex: "half" }), none.env);
  assert.equal(chunked.status, 413);
  assert.ok(cancelled, "the rest is not read");
  assert.equal(none.seen.length, 0, "nothing refused reaches the relay");
});

test("relay: a picture goes to the tab as a head and binary parts, and the tab's answer comes back", async () => {
  const now = { t: T0 };
  const { relay, tab } = relayWith(now);
  const ws = await tab();
  const frames = [];
  ws.send = (data) => { if (ws.closed) throw new Error("closed"); frames.push(typeof data === "string" ? JSON.parse(data) : new Uint8Array(data)); };
  const bytes = new Uint8Array(600 * 1024).map((_, i) => i % 251);
  const done = relay.image({ code: "c".repeat(22), type: "image/jpeg", bytes: bytes.buffer });
  await new Promise((r) => setTimeout(r, 0));
  const head = frames[0];
  assert.deepEqual({ ...head, id: "" }, { type: "image", id: "", code: "c".repeat(22), mime: "image/jpeg", parts: 3, size: bytes.byteLength });
  const parts = frames.slice(1);
  assert.equal(parts.length, 3);
  const joined = new Uint8Array(bytes.byteLength);
  let at = 0;
  parts.forEach((f, n) => {
    assert.equal(new TextDecoder().decode(f.subarray(0, 36)), head.id);
    assert.equal(new DataView(f.buffer).getUint32(36), n);
    joined.set(f.subarray(40), at);
    at += f.byteLength - 40;
  });
  assert.equal(at, bytes.byteLength);
  assert.ok(joined.every((b, i) => b === bytes[i]));
  await relay.webSocketMessage(ws, JSON.stringify({ type: "result", id: head.id, result: { imageId: "c".repeat(22) } }));
  assert.deepEqual(await done, { status: "ok", result: { imageId: "c".repeat(22) }, error: undefined });
  assert.equal(relay.pending.size, 0);
  // A socket that fails: no-tab, once.
  ws.send = () => { throw new Error("closed"); };
  assert.deepEqual(await relay.image({ code: "c".repeat(22), type: "image/png", bytes: new Uint8Array(3).buffer }), { status: "no-tab" });
  // No pairing, or a disconnected one: nothing is sent.
  const other = relayWith(now);
  assert.deepEqual(await other.relay.image({ code: "c".repeat(22), type: "image/png", bytes: new Uint8Array(3).buffer }), { status: "unauthorized" });
  other.ctx.storage.data.set("gone", { reason: "revoked", agentHash: AH });
  assert.deepEqual(await other.relay.image({ code: "c".repeat(22), type: "image/png", bytes: new Uint8Array(3).buffer }), { status: "unauthorized" });
});
