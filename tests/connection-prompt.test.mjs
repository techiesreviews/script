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
  assert.match(prompt, /It works until I press Disconnect MCP or the editor goes unused for 60 days\./, "and says it also ends after 60 days unused");
});

test("connection prompt: the Claude Code, Codex and JSON settings are well formed", () => {
  assert.ok(prompt.includes(`claude mcp add --transport http script-editor ${origin}/mcp --header "Authorization: Bearer ${token}"`));
  assert.ok(prompt.includes(`[mcp_servers.script-editor]\n     url = "${origin}/mcp"\n     http_headers = { Authorization = "Bearer ${token}" }`));
  const json = JSON.parse(prompt.match(/^\s*(\{ "mcpServers".*\})$/m)[1]);
  assert.deepEqual(json.mcpServers["script-editor"], { url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token}` } });
});

test("connection prompt: the preview has its own entry, so it never replaces the live connection", () => {
  const preview = "https://preview-script.techies.tools";
  const text = new Function("location", "agent", `${src}\nreturn connectionPrompt();`)(new URL(preview), { agentKey: token });
  assert.ok(text.includes(`claude mcp add --transport http script-editor-preview ${preview}/mcp `));
  assert.ok(text.includes("[mcp_servers.script-editor-preview]"));
  assert.deepEqual(Object.keys(JSON.parse(text.match(/^\s*(\{ "mcpServers".*\})$/m)[1]).mcpServers), ["script-editor-preview"]);
  assert.doesNotMatch(text, /script-editor(?!-preview)/);
});

// The tab's side of the pairing (TOOLS-586): the functions are read from app.js and run with a stand-in store,
// address bar and relay messages.
const fn = (name) => app.match(new RegExp(`^function ${name}\\(.*\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, "m"))?.[0];
async function pairingSide({ hash = "", guest = false, room = null, saved, paired = false } = {}) {
  const link = await import("../public/agent-link.js");
  const kept = new Map(saved === undefined ? [] : [["agent", saved]]);
  if (paired) kept.set("pairedBefore", true); // this browser kept a pairing at some time before
  const location = { hash, pathname: "/", search: "" };
  const history = { replaceState: (_s, _t, url) => { location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : ""; } };
  const store = { get: (k) => kept.get(k), set: (k, v) => (kept.set(k, v), true), del: (k) => kept.delete(k) };
  const agent = { key: null, agentKey: null, offer: null, ready: false, ws: null, state: "off", info: null, retry: 0, timer: 0, waiters: [] };
  agent.offerName = "";
  // A stand-in socket: the test fires its events and sees the keys it was opened with.
  const sockets = [];
  class WebSocket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.on = {}; this.sent = []; this.readyState = 1; sockets.push(this); }
    addEventListener(type, f) { this.on[type] = f; }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
    fire(type, e = {}) { this.on[type]?.(e); }
  }
  const names = ["keepPairing", "keptPairing", "takePairLink", "takeOffer", "onRelayMessage", "connectRelay", "forgetAgent", "dropWaiters", "disconnectAgent"];
  const body = names.map((n) => { assert.ok(fn(n), `${n} is found in app.js`); return fn(n); }).join("\n");
  const make = new Function("agent", "store", "location", "history", "roomLink", "state", "parsePairKey", "tabKeyFor", "readPairLink", "renderAgent",
    "WebSocket", "relayUrl", "relayProtocols", "brollApi", "needBroll", "handleCall", "setTimeout", "clearTimeout",
    `${body}\nreturn { ${names.join(", ")} };`);
  const side = make(agent, store, location, history, room, { guest }, link.parsePairKey, link.tabKeyFor, link.readPairLink, () => {},
    WebSocket, () => "wss://relay", (key, agentKey) => [key, agentKey], null, null, () => {}, () => 0, () => {});
  return { ...side, agent, kept, location, link, sockets };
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

test("pairing in the tab: a browser that never paired takes a #pair= link with no click and leaves the address bar at once", async () => {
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

test("pairing in the tab: the 'paired before' mark comes only when the relay takes the pairing", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${p.agentKey}` });
  assert.equal(s.takePairLink(), true);
  assert.equal(s.kept.has("pairedBefore"), false, "not yet: the relay has not taken the link");
  s.connectRelay();
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  assert.equal(s.kept.get("pairedBefore"), true, "this browser has paired now, so a later link waits for a click");
});

test("pairing in the tab: a first link the relay refuses (4003) before ready leaves the browser unmarked, so the next link needs no click", async () => {
  const { link } = await pairingSide();
  const refused = link.newPairing(), next = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${refused.agentKey}` });
  assert.equal(s.takePairLink(), true, "taken with no click");
  s.connectRelay();
  s.sockets[0].fire("close", { code: 4003 });
  assert.equal(s.agent.key, null, "the refused pairing is forgotten");
  assert.equal(s.kept.has("agent"), false);
  assert.equal(s.kept.has("pairedBefore"), false, "the browser never paired, so it stays unmarked");
  assert.equal(s.agent.state, "off");
  s.location.hash = `#pair=${next.agentKey}`;
  assert.equal(s.takePairLink(), true, "the next link is again taken with no click");
  assert.equal(s.agent.agentKey, next.agentKey);
});

test("pairing in the tab: a second link that came while the first was unanswered waits for the click when the relay refuses the first, and the browser stays unmarked", async () => {
  const { link } = await pairingSide();
  const first = link.newPairing(), second = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${first.agentKey}` });
  assert.equal(s.takePairLink(), true, "the first link is taken with no click");
  s.connectRelay();
  s.location.hash = `#pair=${second.agentKey}`;
  assert.equal(s.takePairLink(), false, "the second link is not taken while the first is in place");
  s.sockets[0].fire("close", { code: 4003 });
  assert.equal(s.agent.state, "offered", "the second link waits on the agent button (stricter, never without the click)");
  assert.equal(s.agent.key, null);
  assert.equal(s.kept.has("pairedBefore"), false, "the relay never took a pairing, so the browser stays unmarked");
});

test("pairing in the tab: a pairing kept from before gets the 'paired before' mark on load only when the relay takes it", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing();
  const s = await pairingSide({ saved: { key: p.tabKey, agent: p.agentKey } });
  const saved = s.keptPairing(s.kept.get("agent"));
  s.keepPairing(saved.agentKey, saved.key); // the page load
  s.connectRelay();
  assert.equal(s.kept.has("pairedBefore"), false, "not on load");
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  assert.equal(s.kept.get("pairedBefore"), true, "once the relay takes it");
});

test("pairing in the tab: a browser that paired before shows a #pair= link on the agent button, and only the click pairs", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${p.agentKey}&agent=Claude%20Code`, paired: true });
  assert.equal(s.takeOffer(), false, "with no link, the click has nothing to take");
  assert.equal(s.takePairLink(), false, "no pairing without the click");
  assert.equal(s.location.hash, "", "the key left the address bar");
  assert.equal(s.agent.key, null);
  assert.equal(s.kept.has("agent"), false, "nothing is kept before the click");
  assert.equal(s.agent.state, "offered", "the agent button offers the link");
  assert.equal(s.agent.offerName, "Claude Code", "with the agent's name");
  assert.equal(s.sockets.length, 0, "the relay is not touched before the click");
  assert.equal(s.takeOffer(), true);
  assert.equal(s.agent.agentKey, p.agentKey, "the click pairs");
  assert.deepEqual(s.kept.get("agent"), { key: s.agent.key, agent: p.agentKey });
  assert.equal(s.agent.state, "waiting");
  assert.equal(s.agent.offer, null);
  assert.deepEqual(s.sockets[0].protocols, [s.agent.key, p.agentKey], "and the tab connects with it");
});

test("pairing in the tab: Disconnect leaves the 'paired before' mark, so the next link waits for the click", async () => {
  const { link } = await pairingSide();
  const p = link.newPairing(), next = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${p.agentKey}` });
  assert.equal(s.takePairLink(), true, "the first pairing needs no click");
  s.connectRelay();
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  s.disconnectAgent();
  assert.equal(s.kept.has("agent"), false, "Disconnect forgets the pairing");
  assert.equal(s.kept.get("pairedBefore"), true, "but not that this browser paired");
  for (const key of [p.agentKey, next.agentKey]) {
    s.location.hash = `#pair=${key}`;
    assert.equal(s.takePairLink(), false, "a link after Disconnect waits for the click");
    assert.equal(s.agent.key, null);
    assert.equal(s.agent.offer, key);
    assert.equal(s.agent.state, "offered");
  }
  assert.equal(s.takeOffer(), true, "the click pairs");
  assert.equal(s.agent.agentKey, next.agentKey, "with the newest link");
});

test("pairing in the tab: Wait for MCP marks the browser as paired too, once the relay takes it", async () => {
  const s = await pairingSide();
  const p = s.link.newPairing();
  s.keepPairing(p.agentKey, p.tabKey);
  s.connectRelay();
  assert.equal(s.kept.has("pairedBefore"), false);
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  assert.equal(s.kept.get("pairedBefore"), true);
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
  s.location.hash = `#pair=${link.newPairing().agentKey}`;
  assert.equal(s.takePairLink(), false);
  assert.equal(s.agent.offer, null, "a link that comes after the relay took the kept pairing is dropped too");
  assert.equal(s.location.hash, "", "and it leaves the address bar");
});

test("pairing in the tab: when the relay refuses the kept pairing (4003, 60 days unused), a waiting link waits for the click; after ready, nothing does", async () => {
  const { link } = await pairingSide();
  const mine = link.newPairing(), other = link.newPairing();
  const s = await pairingSide({ hash: `#pair=${other.agentKey}&agent=codex`, saved: { key: mine.tabKey, agent: mine.agentKey } });
  const saved = s.keptPairing(s.kept.get("agent"));
  s.keepPairing(saved.agentKey, saved.key); // the page load: the kept pairing first
  s.connectRelay();
  assert.deepEqual(s.sockets[0].protocols, [mine.tabKey, mine.agentKey]);
  assert.equal(s.takePairLink(), false, "the kept pairing is tried first");
  assert.equal(s.agent.offer, other.agentKey);
  s.sockets[0].fire("close", { code: 4003 });
  assert.equal(s.agent.key, null, "the refused pairing is forgotten");
  assert.equal(s.kept.has("agent"), false);
  assert.equal(s.agent.state, "offered", "this browser paired before, so the link waits on the agent button");
  assert.equal(s.agent.offerName, "codex");
  assert.equal(s.sockets.length, 1, "and nothing connects before the click");
  assert.equal(s.takeOffer(), true);
  assert.equal(s.agent.agentKey, other.agentKey, "the click puts the link's pairing in place of the refused one");
  assert.equal(link.parsePairKey(s.agent.key).id, link.parsePairKey(other.agentKey).id, "with a fresh tab half of the same id");
  assert.notEqual(s.agent.key, mine.tabKey);
  assert.deepEqual(s.kept.get("agent"), { key: s.agent.key, agent: other.agentKey }, "kept for the next reload");
  assert.equal(s.agent.state, "waiting");
  assert.equal(s.agent.offer, null);
  assert.deepEqual(s.sockets[1].protocols, [s.agent.key, other.agentKey], "and the tab connects with it");

  const t = await pairingSide();
  t.keepPairing(mine.agentKey, mine.tabKey);
  t.connectRelay();
  t.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  t.sockets[0].fire("close", { code: 4003 });
  assert.equal(t.agent.key, null, "an ended pairing is forgotten");
  assert.equal(t.kept.has("agent"), false);
  assert.equal(t.agent.state, "off");
  assert.equal(t.sockets.length, 1, "and the tab does not reconnect");
});

test("pairing in the tab: a bridge's link dropped while another pairing held is taken when opened again after Disconnect", async () => {
  const { link } = await pairingSide();
  const mine = link.newPairing(), bridge = link.newPairing();
  const s = await pairingSide();
  s.keepPairing(mine.agentKey, mine.tabKey);
  s.connectRelay();
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  s.location.hash = `#pair=${bridge.agentKey}`;
  assert.equal(s.takePairLink(), false);
  assert.equal(s.agent.offer, null, "dropped: the kept pairing holds");
  s.disconnectAgent();
  assert.deepEqual(s.sockets[0].sent, [{ type: "revoke" }], "Disconnect ends the kept pairing");
  assert.equal(s.kept.has("agent"), false);
  s.location.hash = `#pair=${bridge.agentKey}`;
  assert.equal(s.takePairLink(), false, "the same link opened again waits for the click");
  assert.equal(s.agent.state, "offered");
  assert.equal(s.takeOffer(), true, "the click pairs");
  assert.equal(s.agent.agentKey, bridge.agentKey);
  assert.deepEqual(s.kept.get("agent"), { key: s.agent.key, agent: bridge.agentKey });
});

test("pairing in the tab: after an ordinary drop a link waits as the offer again until the next try is taken", async () => {
  const { link } = await pairingSide();
  const mine = link.newPairing(), other = link.newPairing();
  const s = await pairingSide();
  s.keepPairing(mine.agentKey, mine.tabKey);
  s.connectRelay();
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  s.sockets[0].fire("close", { code: 1006 });
  assert.equal(s.agent.agentKey, mine.agentKey, "a drop keeps the pairing");
  s.location.hash = `#pair=${other.agentKey}`;
  assert.equal(s.takePairLink(), false);
  assert.equal(s.agent.offer, other.agentKey, "the relay has not taken it on this try yet");
  s.connectRelay();
  s.sockets[1].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  assert.equal(s.agent.offer, null, "the next try took the kept pairing, so the link is dropped");
  assert.equal(s.agent.agentKey, mine.agentKey, "and the kept pairing stays");
  assert.deepEqual(s.kept.get("agent"), { key: mine.tabKey, agent: mine.agentKey });
});

test("pairing in the tab: in a tab a newer tab took over (4001), a link waits as the offer and a later refusal takes it", async () => {
  const { link } = await pairingSide();
  const mine = link.newPairing(), other = link.newPairing();
  const s = await pairingSide();
  s.keepPairing(mine.agentKey, mine.tabKey);
  s.connectRelay();
  s.sockets[0].fire("message", { data: JSON.stringify({ type: "ready", createdAt: 1, expiresAt: 2 }) });
  s.sockets[0].fire("close", { code: 4001 });
  assert.equal(s.agent.state, "elsewhere");
  assert.equal(s.sockets.length, 1, "the older tab does not reconnect by itself");
  s.location.hash = `#pair=${other.agentKey}`;
  assert.equal(s.takePairLink(), false);
  assert.equal(s.agent.offer, other.agentKey, "this tab holds no taken pairing now, so the link waits");
  assert.equal(s.agent.agentKey, mine.agentKey, "and the kept pairing is not replaced yet");
  s.connectRelay();
  s.sockets[1].fire("close", { code: 4003 });
  assert.equal(s.agent.state, "offered", "once the kept pairing is refused, the link waits for the click");
  assert.equal(s.takeOffer(), true);
  assert.equal(s.agent.agentKey, other.agentKey, "and the click puts the link's pairing in its place");
  assert.equal(s.agent.offer, null);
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
  const share = html.match(/<button\b[^>]*\bid="shareBtn"[^>]*>/)?.[0].match(/\bclass="([^"]*)"/)?.[1].split(/\s+/) ?? [];
  assert.ok(share.includes("tb--icon") && share.includes("share__btn"), "Share to edit is an icon button");
  assert.match(html, /id="agentBtn"[^>]*>.*data-icon="mcp"/);
  // The MCP mark until connected. A link waiting for the click never shows it: a named link shows that agent's logo,
  // one without a name the unknown agent's sparkle, never the chain Share shows as "Copy edit link".
  assert.match(app, /const key = agent\.state === "on" \? brand\.icon : agent\.state === "offered" \? agentBrand\(agent\.offerName\)\.icon : "mcp"/);
});

test("top bar: a waiting link without a name shows a mark nothing else in the top bar uses", async () => {
  const { agentBrand } = await import("../public/agent-brand.js");
  const nameless = agentBrand("").icon;
  assert.equal(nameless, "ai-sparkle");
  const share = readFileSync(new URL("../public/together/share-button.js", import.meta.url), "utf8");
  const shareMarks = share.match(/icons\[([^\]]*)\]/)[1].match(/"[\w-]+"/g).map((k) => JSON.parse(k));
  assert.ok(shareMarks.includes("link"), "Share's marks are read from its button");
  assert.ok(!shareMarks.includes(nameless), "not one of Share's marks");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const bar = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.ok(!bar.includes(`data-icon="${nameless}"`), "and no other top-bar button shows it");
});

test("top bar: a waiting link stands out from the plain agent button at every width, not only by its label", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  // Outside any width query, so it holds where the labels are hidden too (under 68rem, and while sharing).
  const rule = css.match(/^\.tb\.agent-btn\[data-state="offered"\] \{([^}]*)\}/m)?.[1];
  assert.ok(rule, "a top-level rule for the waiting link");
  assert.match(rule, /background: var\(--accent-faint\)/);
  assert.match(rule, /border-color: color-mix\(in oklch, var\(--accent\) 45%, transparent\)/);
  // A held press shows on a desktop too: the pressed rule comes after the hover one (same weight, the later wins).
  const hover = css.indexOf('.tb.agent-btn[data-state="offered"]:hover'), press = css.indexOf('.tb.agent-btn[data-state="offered"]:active');
  assert.ok(hover > 0 && press > hover, "the pressed look comes after the hover look");
});

test("pairing in the tab: a waiting link never reads like the plain agent button, also without a name", () => {
  const label = new Function("agentBrand", `${fn("agentOfferLabel")}\nreturn agentOfferLabel;`)((n) => ({ name: n === "codex" ? "Codex" : n }));
  assert.equal(label("codex"), "Connect Codex", "a named link names its agent");
  assert.equal(label(""), "Connect linked agent", "a link without a name says it comes from a link, so a click meant for the menu is not taken as a yes");
  for (const n of ["your agent", "Your Agent", "your-agent", " YOUR  agent "]) {
    assert.equal(label(n), "Connect linked agent", `a link named ${JSON.stringify(n)} does not copy the plain button`);
  }
  assert.equal(label("your agent helper"), "Connect your agent helper", "only an exact copy is replaced");
  const cyrillicO = String.fromCharCode(0x43e);
  assert.equal(label(`y${cyrillicO}ur agent`), "Connect linked agent", "a name with look-alike letters from another alphabet is not shown");
  assert.equal(label("Café helper"), "Connect linked agent", "any letter outside plain ASCII is replaced, as docs/words.md says");
  assert.match(fn("renderAgent"), /const offerLabel = agentOfferLabel\(agent\.offerName\);/);
});
