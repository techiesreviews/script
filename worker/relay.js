// Live relay between the agent (MCP over HTTP) and the open editor tab (WebSocket).
// One Durable Object per pairing (public/agent-link.js), found by the hash of the pairing's id. It stores only
//   meta: { tabHash, agentHash, createdAt, usedAt, expiresAt, agent: { name, version } | null }
// with the hashes of the tab's and the agent's keys, never a key and never script text: calls and results pass through
// memory. Each use of the tab (at most one write an hour) moves expiresAt to 60 days on; the agent's use does not, so a
// leaked agent key alone cannot keep a pairing alive. An alarm just after expiresAt ends a pairing whose tab is gone.
// When a pairing ends (Disconnect, or its time) everything is erased except
//   gone: { reason: "revoked" | "expired", agentHash }
// so its keys can never start it again. The pairing's own agent hears why it is refused: disconnected (blocked), ended
// by its time (expired), or not started by a tab yet (pending).
import { DurableObject } from "cloudflare:workers";
import { PAIR_IDLE_MS } from "../public/agent-link.js";

export const ALARM_SLACK_MS = 60_000;
const IMAGE_PART = 256 * 1024;
// A tab's use moves the end of the pairing at most once an hour, so a busy tab does not write on every reload.
const TOUCH_EVERY_MS = 60 * 60 * 1000;
const HASH_RE = /^[0-9a-f]{64}$/;

// Waits for the tab's answer to `id`, kept in `pending` before `send()` runs. A send that gives false is "no-tab".
const answerTo = (pending, ws, id, ms, send) => new Promise((resolve) => {
  const timer = setTimeout(() => { pending.delete(id); resolve({ status: "timeout" }); }, ms);
  pending.set(id, { ws, done: (r) => { clearTimeout(timer); pending.delete(id); resolve(r); } });
  if (!send()) pending.get(id)?.done({ status: "no-tab" });
});

export class Relay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.pending = new Map();
    // Keepalive pings from the tab are answered without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  now() { return Date.now(); }
  // The pairing, or null. A note from the 8-hour tokens (no agentHash) is erased when it is met.
  async meta() {
    const meta = (await this.ctx.storage.get("meta")) ?? null;
    if (meta && !meta.agentHash) {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      return null;
    }
    return meta;
  }
  async gone() {
    return (await this.ctx.storage.get("gone")) ?? null;
  }
  // Every write of the pairing sets the alarm, so no pairing outlives its time.
  async save(meta) {
    await this.ctx.storage.put("meta", meta);
    await this.ctx.storage.setAlarm(meta.expiresAt + ALARM_SLACK_MS);
  }
  // The tab was used: 60 more days from now (written at most once an hour).
  async touch(meta) {
    const now = this.now();
    if (now - meta.usedAt < TOUCH_EVERY_MS) return meta;
    const used = { ...meta, usedAt: now, expiresAt: now + PAIR_IDLE_MS };
    await this.save(used);
    return used;
  }
  // A pairing past its time stays usable while its tab is open (the alarm would extend it a moment later).
  async live(meta) {
    if (!meta) return null;
    if (this.now() < meta.expiresAt) return meta;
    return this.tab() ? await this.touch(meta) : null;
  }
  // The pairing ends: whatever waits is refused, every socket is told why, and only the note that it is gone stays.
  async end(reason, agentHash) {
    for (const p of this.pending.values()) p.done({ status: "unauthorized" });
    for (const s of this.ctx.getWebSockets()) { try { s.close(4003, reason); } catch { /* closed */ } }
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put("gone", { reason, agentHash });
    await this.ctx.storage.deleteAlarm();
  }
  tab() {
    return this.ctx.getWebSockets("tab").at(-1) ?? null;
  }
  send(ws, message) {
    try { ws.send(JSON.stringify(message)); return true; } catch { return false; }
  }

  // The tab connects here. The Worker has checked that both keys belong to this pairing's id and passes their hashes.
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const tabHash = request.headers.get("X-Pair-Tab") ?? "";
    const agentHash = request.headers.get("X-Pair-Agent") ?? "";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const answer = () => new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "script-editor" } });
    // Not kept: accepted only to say why, then closed, like the Worker and the room do (a socket handed to the
    // hibernation API and closed at once did not finish closing in wrangler dev).
    const refuse = (reason) => { server.accept(); server.close(4003, reason); return answer(); };

    if (!HASH_RE.test(tabHash) || !HASH_RE.test(agentHash)) return refuse("invalid");
    const gone = await this.gone();
    if (gone) return refuse(gone.reason);
    const now = this.now();
    let meta = await this.meta();
    if (meta && now >= meta.expiresAt && !this.tab()) {
      await this.end("expired", meta.agentHash);
      return refuse("expired");
    }
    if (!meta) {
      meta = { tabHash, agentHash, createdAt: now, usedAt: now, expiresAt: now + PAIR_IDLE_MS, agent: null };
      await this.save(meta);
    } else if (meta.tabHash !== tabHash || meta.agentHash !== agentHash) {
      return refuse("invalid");
    } else {
      meta = await this.touch(meta);
    }
    // Only the newest tab receives calls.
    for (const old of this.ctx.getWebSockets("tab")) {
      try { old.close(4001, "Open in another tab"); } catch { /* already closed */ }
    }
    this.ctx.acceptWebSocket(server, ["tab"]);
    this.send(server, { type: "ready", createdAt: meta.createdAt, expiresAt: meta.expiresAt });
    if (meta.agent) this.send(server, { type: "agent", ...meta.agent });
    return answer();
  }

  async webSocketMessage(ws, data) {
    let msg;
    try { msg = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)); } catch { return; }
    if (msg?.type === "result" && typeof msg.id === "string") {
      const p = this.pending.get(msg.id);
      if (p) p.done({ status: "ok", result: msg.result, error: msg.error });
    } else if (msg?.type === "ping") {
      this.send(ws, { type: "pong" });
    } else if (msg?.type === "revoke") {
      // Disconnect: the pairing ends for good. Without a pairing there is nothing to end, and a note stays as it is.
      const meta = await this.meta();
      if (meta) return this.end("revoked", meta.agentHash);
      for (const p of this.pending.values()) p.done({ status: "unauthorized" });
      for (const s of this.ctx.getWebSockets()) { try { s.close(4003, "revoked"); } catch { /* closed */ } }
    }
  }

  async webSocketError(ws) {
    if (ws.readyState === WebSocket.CLOSED) return this.webSocketClose(ws, 1006);
  }

  async webSocketClose(ws, code) {
    // A replacement tab may already have calls of its own when the old socket closes.
    for (const p of this.pending.values()) {
      if (p.ws === ws) p.done({ status: "no-tab" });
    }
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye"); } catch { /* closed */ }
  }

  // The pairing's time is up: with its tab still open it goes on, else it ends.
  async alarm() {
    const meta = await this.meta();
    if (!meta) return this.ctx.storage.deleteAlarm();
    const due = meta.expiresAt + ALARM_SLACK_MS;
    const now = this.now();
    if (now < due) return this.ctx.storage.setAlarm(due);
    if (this.tab()) return this.save({ ...meta, usedAt: now, expiresAt: now + PAIR_IDLE_MS });
    await this.end("expired", meta.agentHash);
  }

  // Why the agent's key is refused when no pairing holds, for its check: disconnected (blocked: it stops), ended by its
  // time (expired: a bridge pairs again), or never started by a tab (pending: a bridge opens the same link again now and
  // then, never a new pairing; an id nothing was stored for looks the same). A key that is not this pairing's is only refused.
  async refusal(key, stored) {
    if (stored) return key === stored.agentHash ? { status: "unauthorized", expired: true } : { status: "unauthorized" };
    const gone = await this.gone();
    if (!gone) return { status: "unauthorized", pending: true };
    if (key !== gone.agentHash) return { status: "unauthorized" };
    return gone.reason === "revoked" ? { status: "unauthorized", blocked: true } : { status: "unauthorized", expired: true };
  }

  // Called by the Worker for each MCP request (and for the agent's check); message.key is the hash of the agent's key.
  async op(message) {
    const stored = await this.meta();
    const meta = await this.live(stored);
    if (!meta) return this.refusal(message.key, stored);
    if (message.key !== meta.agentHash) return { status: "unauthorized" };
    if (message.op === "auth") return { status: "ok" };
    if (message.op === "check") return { status: "ok", expiresAt: meta.expiresAt };
    if (message.op === "agent") {
      const agent = { name: String(message.name ?? "").slice(0, 60), version: String(message.version ?? "").slice(0, 30) };
      await this.save({ ...meta, agent });
      const ws = this.tab();
      if (ws) this.send(ws, { type: "agent", ...agent });
      return { status: "ok" };
    }
    if (message.op === "call") {
      const ws = this.tab();
      if (!ws) return { status: "no-tab" };
      const id = crypto.randomUUID();
      const timeout = Math.min(Math.max(Number(message.timeout) || 10_000, 1_000), 35_000);
      return await answerTo(this.pending, ws, id, timeout, () => this.send(ws, { type: "call", id, tool: message.tool, args: message.args ?? {} }));
    }
    return { status: "ok" };
  }

  // A picture from the agent (step K), from the Worker's upload address, answered by the tab like a call. Never
  // stored. A JSON head { type: "image", id, code, mime, parts, size }, then the bytes in binary parts of IMAGE_PART:
  // each part starts with the head's id (36 bytes) and its number (4 bytes), so WebSocket messages stay small and
  // nothing is re-encoded. The address names the relay by the hash of the pairing's id and carries a one-time code
  // the tab gave the agent, so it needs no key.
  async image({ code, type, bytes }) {
    if (!(await this.live(await this.meta()))) return { status: "unauthorized" };
    const ws = this.tab();
    if (!ws) return { status: "no-tab" };
    const data = new Uint8Array(bytes);
    const id = crypto.randomUUID();
    const parts = Math.max(1, Math.ceil(data.byteLength / IMAGE_PART));
    return await answerTo(this.pending, ws, id, 30_000, () => {
      if (!this.send(ws, { type: "image", id, code, mime: type, parts, size: data.byteLength })) return false;
      const head = new TextEncoder().encode(id);
      for (let part = 0; part < parts; part++) {
        const chunk = data.subarray(part * IMAGE_PART, (part + 1) * IMAGE_PART);
        const frame = new Uint8Array(40 + chunk.byteLength);
        frame.set(head, 0);
        new DataView(frame.buffer).setUint32(36, part);
        frame.set(chunk, 40);
        try { ws.send(frame.buffer); } catch { return false; }
      }
      return true;
    });
  }
}
