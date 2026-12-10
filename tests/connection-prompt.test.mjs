import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Lex, 2026-10-29: the copied prompt connects any MCP agent, not only Claude Code.
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// The test reads the function's source text from app.js and runs it with a stand-in location and token.
const src = app.match(/^function connectionPrompt\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const origin = "https://script.techies.tools";
// The agent's half of the pairing (TOOLS-586); the tab's own half never leaves the tab.
const token = `sp1.${"B".repeat(22)}.${"A".repeat(43)}`;
const prompt = src && new Function("location", "agent", `${src}\nreturn connectionPrompt();`)({ origin }, { agentKey: token, key: `sp1.${"B".repeat(22)}.${"T".repeat(43)}` });

test("connection prompt: the server and header come first, for any MCP client", () => {
  assert.ok(src, "connectionPrompt is found in app.js");
  const lines = prompt.split("\n");
  assert.equal(lines[1], `Server: ${origin}/mcp (Streamable HTTP)`);
  assert.equal(lines[2], `Header: Authorization: Bearer ${token}`);
  assert.match(prompt, /already there, replace it/, "a reconnect replaces the old entry");
  assert.ok(!prompt.includes("T".repeat(43)), "the tab's key stays in the tab");
  assert.doesNotMatch(prompt, /8 hours/, "the connection lasts until Disconnect, not 8 hours");
});

test("connection prompt: the Claude Code, Codex and JSON settings are well formed", () => {
  assert.ok(prompt.includes(`claude mcp add --transport http script-editor ${origin}/mcp --header "Authorization: Bearer ${token}"`));
  assert.ok(prompt.includes(`[mcp_servers.script-editor]\n     url = "${origin}/mcp"\n     http_headers = { Authorization = "Bearer ${token}" }`));
  const json = JSON.parse(prompt.match(/^\s*(\{ "mcpServers".*\})$/m)[1]);
  assert.deepEqual(json.mcpServers["script-editor"], { url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token}` } });
});

// The tab's side of the pairing (TOOLS-586): the functions are read from app.js and run with a stand-in store,
// address bar and relay messages.
const fn = (name) => app.match(new RegExp(`^function ${name}\\(.*\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, "m"))?.[0];
async function pairingSide({ hash = "", guest = false, room = null, saved } = {}) {
  const link = await import("../public/agent-link.js");
  const kept = new Map(saved === undefined ? [] : [["agent", saved]]);
  const location = { hash, pathname: "/", search: "" };
  const history = { replaceState: (_s, _t, url) => { location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : ""; } };
  const store = { get: (k) => kept.get(k), set: (k, v) => (kept.set(k, v), true), del: (k) => kept.delete(k) };
  const agent = { key: null, agentKey: null, offer: null, state: "off", info: null };
  const body = ["keepPairing", "keptPairing", "takePairLink", "onRelayMessage"].map((n) => { assert.ok(fn(n), `${n} is found in app.js`); return fn(n); }).join("\n");
  const make = new Function("agent", "store", "location", "history", "roomLink", "state", "parsePairKey", "tabKeyFor", "readPairLink", "renderAgent",
    `${body}\nreturn { keepPairing, keptPairing, takePairLink, onRelayMessage };`);
  const side = make(agent, store, location, history, room, { guest }, link.parsePairKey, link.tabKeyFor, link.readPairLink, () => {});
  return { ...side, agent, kept, location, link };
}

test("pairing in the tab: a kept pairing is used only when both halves are well formed and share an id", async () => {
  const { keptPairing, link } = await pairingSide();
  const p = link.newPairing(), q = link.newPairing();
  assert.deepEqual(keptPairing({ key: p.tabKey, agent: p.agentKey }), { key: p.tabKey, agentKey: p.agentKey });
  assert.equal(keptPairing({ key: p.tabKey, agent: q.agentKey }), null, "halves of two pairings");
  assert.equal(keptPairing({ token: "se2-old-8-hour-token" }), null, "an 8-hour token from before");
  assert.equal(keptPairing({ key: "A".repeat(43), agent: "B".repeat(43) }), null, "43-character keys from before");
  assert.equal(keptPairing(undefined), null);
});

test("pairing in the tab: a #pair= link pairs a tab that has none and leaves the address bar at once", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing();
  const { takePairLink, agent, kept, location } = await pairingSide({ hash: `#pair=${p.agentKey}` });
  assert.equal(takePairLink(), true);
  assert.equal(location.hash, "", "the key left the address bar");
  assert.equal(agent.agentKey, p.agentKey);
  assert.equal(link.parsePairKey(agent.key).id, link.parsePairKey(p.agentKey).id, "the tab's half shares the link's id");
  assert.notEqual(agent.key, p.agentKey, "the tab makes its own secret");
  assert.deepEqual(kept.get("agent"), { key: agent.key, agent: p.agentKey }, "kept for the next reload");
});

test("pairing in the tab: a guest's or a room's tab ignores a #pair= link", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing();
  for (const opts of [{ guest: true }, { room: { id: "room" } }]) {
    const { takePairLink, agent, kept } = await pairingSide({ hash: `#pair=${p.agentKey}`, ...opts });
    assert.equal(takePairLink(), false);
    assert.equal(agent.key, null);
    assert.equal(kept.has("agent"), false);
  }
});

test("pairing in the tab: a link while a pairing is kept waits as the offer, and goes once the kept one holds", async () => {
  const { link } = await pairingSide();
  const mine = link.newPairing(), other = link.newPairing();
  const same = await pairingSide({ hash: `#pair=${mine.agentKey}` });
  same.keepPairing(mine.agentKey, mine.tabKey);
  assert.equal(same.takePairLink(), false);
  assert.equal(same.agent.offer, null, "the link of the kept pairing itself is no offer");

  const s = await pairingSide({ hash: `#pair=${other.agentKey}` });
  s.keepPairing(mine.agentKey, mine.tabKey);
  assert.equal(s.takePairLink(), false);
  assert.equal(s.agent.offer, other.agentKey, "another pairing's link waits");
  assert.equal(s.agent.agentKey, mine.agentKey, "the kept pairing stays");
  assert.deepEqual(s.kept.get("agent"), { key: mine.tabKey, agent: mine.agentKey }, "the offer is not stored");
  s.onRelayMessage({ type: "ready", createdAt: 1, expiresAt: 2 });
  assert.equal(s.agent.offer, null, "the relay took the kept pairing, so the offer is dropped and can't be taken later");
});

test("connection prompt: it names the prompt and the tools that answer asks", () => {
  for (const name of ["watch_script", "wait_for_asks", "answer_ask", "answer_broll", "sketch_shot"]) assert.ok(prompt.includes(name), name);
});

test("top bar: no \"Saved\" time is shown (Lex, 2026-10-29); unsaved, saving and not saved still are", () => {
  const fn = app.match(/^function renderSaveState\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
  assert.ok(fn, "renderSaveState is found in app.js");
  assert.doesNotMatch(fn, /Saved /);
  assert.doesNotMatch(fn, /"saved"/);
  for (const shown of ['"Saving…"', '"Not saved"', '"Unsaved changes"']) assert.ok(fn.includes(shown), shown);
  assert.doesNotMatch(fn, /In this browser/);
});

test("top bar (Lex, 2026-10-29): Export last and primary with Export all first; Share icon-only; the MCP mark until connected", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const end = html.slice(html.indexOf('<div class="top__end">'), html.indexOf("</header>"));
  const buttons = [...end.matchAll(/<(?:button|div) class="([^"]*)" id="(\w+)"/g)].map((m) => [m[2], m[1]]).filter(([id]) => /Btn$|^share$/.test(id));
  assert.equal(buttons.at(-1)[0], "exportBtn");
  assert.match(buttons.at(-1)[1], /\btb--primary\b/);
  assert.match(html, /id="exportMenu" popover>\s*<button class="menu-action menu-action--primary" type="button" data-export="all">/);
  assert.match(html, /id="shareBtn"[^>]*class|class="tb tb--icon share__btn" id="shareBtn"/);
  assert.match(html, /id="agentBtn"[^>]*>.*data-icon="mcp"/);
  assert.match(app, /const key = agent\.state === "on" \? brand\.icon : "mcp"/);
});
