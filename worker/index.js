// script.techies.tools Worker: static assets, the agent's pairing check (/api/agent-token), the live relay
// (/api/relay), rooms for working together (/api/room) and MCP (/mcp).
import { Relay } from "./relay.js";
import { Room, PROTOCOL as ROOM_PROTOCOL } from "./room.js";
import { handleMcp, bearer, readUpTo, DISCONNECTED, UNAUTHORIZED } from "./mcp.js";
import { parsePairKey, sha256hex } from "../public/agent-link.js";
import { IMAGE_UPLOAD_MAX, IMAGE_TYPES } from "../public/broll.js";
import { ROOM_RE, KEY_RE } from "../public/together/link.js";

export { Relay, Room };
// The agent's check, when its pairing ran out of time or no tab has started it yet.
const EXPIRED = "This agent connection expired: the script editor was not used for 60 days. Pair again.";
const NOT_STARTED = "Waiting for the script editor tab to take this pairing.";
// A picture from the agent (step K): /mcp/images/<the pairing id's hash>/<a one-time code the tab gave out>.
const IMAGE_PATH_RE = /^\/mcp\/images\/([0-9a-f]{64})\/([A-Za-z0-9_-]{22})$/;

// One relay object per pairing, named by the hash of the pairing's id (public/agent-link.js).
async function relayStub(env, id) {
  return env.RELAY.get(env.RELAY.idFromName(await sha256hex(id)));
}
const noindex = (response) => {
  if (response.status === 101) return response;
  const r = new Response(response.body, response);
  r.headers.set("X-Robots-Tag", "noindex");
  return r;
};
// What both WebSocket routes refuse first: no upgrade, or another website. null when neither.
function refuseSocket(request, url) {
  if (request.headers.get("Upgrade") !== "websocket") return noindex(Response.json({ error: "Expected a WebSocket" }, { status: 426 }));
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return noindex(Response.json({ error: "Forbidden" }, { status: 403 }));
  return null;
}
// The subprotocols a socket asks for, and `part(prefix)`: the first one with that prefix, without it ("" when none).
function subprotocols(request) {
  const protocols = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((p) => p.trim());
  return { protocols, part: (prefix) => protocols.find((p) => p.startsWith(prefix))?.slice(2) ?? "" };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/agent-token") {
      // The agent's check (and the fleet bridge's renew step) that its pairing still holds. It hands out no key:
      // a pairing starts only from the tab, and it does not extend one. A 401 says why: blocked (disconnected: stop),
      // expired (its time ran out: pair again by a new #pair= link) or pending (no tab has started it yet: open the
      // same link again now and then, never a new pairing); a plain 401 is a key that is not this pairing's.
      const say = (status, body, headers = {}) => noindex(Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } }));
      if (request.method !== "POST") return say(405, { error: "Method not allowed" }, { Allow: "POST" });
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return say(403, { error: "Forbidden" });
      const auth = bearer(request);
      if (!auth) return say(401, { error: UNAUTHORIZED });
      const r = await (await relayStub(env, auth.id)).op({ op: "check", key: await sha256hex(auth.key) });
      if (r.status === "ok") return say(200, { ok: true, expiresAt: r.expiresAt });
      if (r.blocked) return say(401, { error: DISCONNECTED, blocked: true });
      if (r.expired) return say(401, { error: EXPIRED, expired: true });
      if (r.pending) return say(401, { error: NOT_STARTED, pending: true });
      return say(401, { error: UNAUTHORIZED });
    }
    if (url.pathname === "/api/relay") {
      const refused = refuseSocket(request, url);
      if (refused) return refused;
      // Both halves of the pairing travel as subprotocols, never in the URL: ["script-editor", "t.<tab key>", "a.<agent key>"].
      // The relay gets only their hashes.
      const { protocols, part } = subprotocols(request);
      const tabKey = part("t."), agentKey = part("a.");
      const tab = parsePairKey(tabKey), agent = parsePairKey(agentKey);
      if (!protocols.includes("script-editor") || !tab || !agent || tab.id !== agent.id) {
        return noindex(Response.json({ error: "Unauthorized" }, { status: 401 }));
      }
      const stub = await relayStub(env, tab.id);
      return stub.fetch("https://relay/tab", {
        headers: { Upgrade: "websocket", "X-Pair-Tab": await sha256hex(tabKey), "X-Pair-Agent": await sha256hex(agentKey) },
      });
    }
    if (url.pathname === "/api/room") {
      const refused = refuseSocket(request, url);
      if (refused) return refused;
      // Room id and keys travel as subprotocols, never in the URL: ["script-editor-room", "r.<room>", "k.<key>", "h.<host key>"?].
      // The room gets only the keys' hashes.
      const { protocols, part } = subprotocols(request);
      const room = part("r."), key = part("k."), host = part("h.");
      if (!protocols.includes(ROOM_PROTOCOL) || !ROOM_RE.test(room) || !KEY_RE.test(key) || (host && !KEY_RE.test(host))) {
        return noindex(Response.json({ error: "Unauthorized" }, { status: 401 }));
      }
      const stub = env.ROOM.get(env.ROOM.idFromName(room));
      const headers = { Upgrade: "websocket", "X-Room-Key": await sha256hex(key) };
      if (host) headers["X-Room-Host"] = await sha256hex(host);
      return stub.fetch("https://room/join", { headers });
    }
    const image = url.pathname.match(IMAGE_PATH_RE);
    if (image) {
      // Passed straight to the open tab through the live relay; nothing is stored. The code is checked by the tab.
      const say = (status, body) => noindex(Response.json(body, { status, headers: { "Cache-Control": "no-store" } }));
      if (request.method !== "PUT" && request.method !== "POST") return say(405, { error: "Send the picture with PUT." });
      const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      if (!IMAGE_TYPES.includes(type)) return say(415, { error: "Send a PNG, JPEG or WebP picture with its Content-Type." });
      if (Number(request.headers.get("Content-Length") || 0) > IMAGE_UPLOAD_MAX) return say(413, { error: `The picture is bigger than ${IMAGE_UPLOAD_MAX / 1024 / 1024} MB.` });
      const bytes = await readUpTo(request.body, IMAGE_UPLOAD_MAX);
      if (!bytes) return say(413, { error: `The picture is bigger than ${IMAGE_UPLOAD_MAX / 1024 / 1024} MB.` });
      if (!bytes.length) return say(400, { error: "The picture is empty." });
      const r = await env.RELAY.get(env.RELAY.idFromName(image[1])).image({ code: image[2], type, bytes: bytes.buffer });
      if (r.status === "ok" && !r.error) return say(200, r.result);
      if (r.status === "ok") return say(400, { error: r.error });
      if (r.status === "no-tab") return say(409, { error: "The script editor is not open. Ask the person to open it and keep the tab open." });
      if (r.status === "timeout") return say(504, { error: "The editor did not answer in time." });
      return say(401, { error: "This address is not valid (any more). Call upload_image again." });
    }
    if (url.pathname === "/mcp") {
      const stubs = new Map();
      const relayFor = (id) => ({
        async op(message) {
          if (!stubs.has(id)) stubs.set(id, await relayStub(env, id));
          return stubs.get(id).op(message);
        },
      });
      return noindex(await handleMcp(request, { relayFor }));
    }
    if (url.pathname.startsWith("/api/")) return noindex(Response.json({ error: "Not found" }, { status: 404 }));
    return env.ASSETS.fetch(request);
  },
};
