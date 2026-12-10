// What the tab and the Worker both know about the agent link (worker/mcp.js, worker/index.js and worker/relay.js import
// it too), written once.
//
// A pairing (TOOLS-586) links one editor tab with one agent until Disconnect or 60 days without the tab. It has an id
// and two keys that share it: the tab's key, kept by the tab, and the agent's key, the Bearer token the agent sends.
// Each key is "sp1.<id>.<secret>": the id is 16 random bytes and each secret 32, in base64url. The relay object is
// found by the hash of the id; it stores only the hashes of the two keys, so neither key can be read back from it.

// A pairing ends after 60 days without its tab; each use of the tab starts the 60 days again.
export const PAIR_IDLE_MS = 60 * 24 * 60 * 60 * 1000;
// The answer to wait_for_asks when nothing was asked: from the tab, or from the Worker when the wait runs out.
export const NO_ASKS = "No asks yet. Call wait_for_asks again to keep listening.";

const PREFIX = "sp1";
export const PAIR_KEY_RE = /^sp1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

function randomB64url(bytes) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const pairKey = (id, secret) => `${PREFIX}.${id}.${secret}`;
// A new pairing: its id, the agent's key and the first tab's key.
export function newPairing() {
  const id = randomB64url(16);
  return { id, agentKey: pairKey(id, randomB64url(32)), tabKey: pairKey(id, randomB64url(32)) };
}
// A new tab key for a pairing the agent started (the agent's key came in a #pair= link).
export const tabKeyFor = (id) => pairKey(id, randomB64url(32));
// { id, secret } for a well-formed key, else null.
export function parsePairKey(key) {
  const m = typeof key === "string" ? key.match(PAIR_KEY_RE) : null;
  return m ? { id: m[1], secret: m[2] } : null;
}
export async function sha256hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// { key, name } from a "#pair=<agent key>" link, with "&agent=<name>" optional (the fleet bridge opens one to pair),
// else null. The name is only shown on the agent button; a name that can't be read is left out.
export function readPairLink(hash) {
  const m = typeof hash === "string" ? hash.match(/^#pair=([^&]+)(?:&agent=([^&]*))?$/) : null;
  if (!m || !parsePairKey(m[1])) return null;
  let name = "";
  try { name = decodeURIComponent(m[2] || "").trim().slice(0, 60); } catch { /* a broken name is no name */ }
  return { key: m[1], name };
}
