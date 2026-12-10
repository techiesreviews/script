#!/usr/bin/env node
// Smoke test for the relay and MCP. Start the Worker first: npx wrangler@4 dev
// Then: node scripts/smoke-relay.mjs [base URL, default http://127.0.0.1:8787]
// It plays the editor tab over WebSocket and the agent over fetch to /mcp. No network beyond the local Worker.
import { newPairing } from "../public/agent-link.js";

const BASE = (process.argv[2] || process.env.SMOKE_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");
const WS_BASE = BASE.replace(/^http/, "ws");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "ok" : "FAIL"} ${label}${extra && !ok ? ` (${extra})` : ""}`);
  if (!ok) failures++;
};
// A pairing is made by the tab (TOOLS-586): the tab's key and the agent's key share one id. The agent's key is the token.
const pairing = newPairing();
const token = pairing.agentKey;
const protocols = (p) => ["script-editor", `t.${p.tabKey}`, `a.${p.agentKey}`];
// What a tab hears when it connects with these keys: the close code, or "open" if it stays open.
function relayAnswer(p) {
  return new Promise((resolve) => {
    const s = new WebSocket(`${WS_BASE}/api/relay`, protocols(p));
    const timer = setTimeout(() => { try { s.close(); } catch { /* closed */ } resolve("open"); }, 2000);
    s.addEventListener("close", (e) => { clearTimeout(timer); resolve(e.code); });
    s.addEventListener("error", () => {});
  });
}
const renew = (key, headers = {}) => fetch(`${BASE}/api/agent-token`, { method: "POST", headers: { ...headers, ...(key ? { Authorization: `Bearer ${key}` } : {}) } });

/* ---------- The fake tab ---------- */
const asks = [];
const waiters = [];
const received = { agent: null, answers: [], broll: [] };
let ws;
function tabConnect() {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(`${WS_BASE}/api/relay`, protocols(pairing));
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (e) => reject(new Error(e.message || "WebSocket error")));
    ws.addEventListener("message", (e) => onTabMessage(JSON.parse(e.data)));
  });
}
const reply = (id, payload) => ws.send(JSON.stringify({ type: "result", id, ...payload }));
const unseen = () => asks.filter((a) => a.status === "waiting");
function take(list) { for (const a of list) a.status = "taken"; return list.map(({ id, scope, action, instruction, quote, context, section, createdAt }) => ({ id, scope, action, instruction, quote, context, section, createdAt })); }
function onTabMessage(m) {
  if (m.type === "agent") received.agent = m;
  if (m.type !== "call") return;
  if (m.tool === "get_script") return reply(m.id, { result: { fileName: "smoke.md", title: "Smoke", markdown: "# Smoke\n\n## 1 · Hook (0:00)\n\nHello there.\n", sections: [{ heading: "1 · Hook (0:00)", spoken: true }], words: 2, spoken: "0:01" } });
  if (m.tool === "wait_for_asks") {
    const now = unseen();
    if (now.length) return reply(m.id, { result: { asks: take(now) } });
    const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reply(m.id, { result: { asks: [], message: "No asks yet. Call wait_for_asks again to keep listening." } }); }, (m.args.waitSeconds ?? 25) * 1000);
    const w = { id: m.id, timer };
    waiters.push(w);
    return;
  }
  if (m.tool === "answer_ask") {
    const a = asks.find((x) => x.id === m.args.askId);
    if (!a || (a.status !== "waiting" && a.status !== "taken")) return reply(m.id, { error: "Unknown ask." });
    // Like the editor (step G): links go in where the quote is in the asked text; the others are skipped.
    if (m.args.kind === "links") {
      const linked = m.args.links.filter((l) => a.quote.includes(l.quote)), skipped = m.args.links.filter((l) => !a.quote.includes(l.quote));
      if (!linked.length) return reply(m.id, { error: "No link went in." });
      a.status = "kept";
      a.answer = { kind: "links", links: linked };
      received.answers.push(m.args);
      return reply(m.id, { result: `Done: ${linked.length} ${linked.length === 1 ? "link is" : "links are"} in the text now. The person can undo them.${skipped.length ? ` Skipped: ${skipped.map((l) => `${JSON.stringify(l.quote)} (not found word for word in the asked text)`).join("; ")}.` : ""}` });
    }
    // Like the editor (step F): a replace or add goes straight into the text and the ask is kept at once.
    const inText = m.args.kind === "replace" || m.args.kind === "add";
    a.status = inText ? "kept" : "answered";
    a.answer = { kind: m.args.kind, text: m.args.text };
    received.answers.push(m.args);
    return reply(m.id, { result: inText ? "Done: the change is in the text now. The person can undo it." : "Shown to the person." });
  }
  if (m.tool === "answer_broll") {
    // The fake tab checks the ask and the changes the way the editor does, in short.
    const a = asks.find((x) => x.id === m.args.askId);
    if (!a || (a.status !== "waiting" && a.status !== "taken")) return reply(m.id, { error: "Unknown ask." });
    if (a.action !== "broll") return reply(m.id, { error: "This ask is not about B-roll. Answer it with answer_ask." });
    if (m.args.changes.some((c) => c.op === "add" && !"Hello there.".includes(c.quote))) return reply(m.id, { error: "Change 1: the quote is not in the spoken text word for word." });
    a.status = "answered";
    a.answer = { kind: "broll", changes: m.args.changes.map((c) => ({ ...c, state: "open" })) };
    received.broll.push(m.args);
    return reply(m.id, { result: "Shown to the person. They choose Keep or Undo per change." });
  }
  // Like the editor: a change's stored state "open" is shown to the agent as "waiting".
  const shown = (answer) => (answer?.kind === "broll" ? { ...answer, changes: answer.changes.map((c) => ({ ...c, state: c.state === "open" ? "waiting" : c.state })) } : answer);
  if (m.tool === "list_asks") return reply(m.id, { result: { asks: asks.map(({ id, action, status, answer }) => ({ id, action, status, answer: shown(answer) })) } });
  reply(m.id, { error: "Unknown tool" });
}
function makeAsk(action = "simpler", instruction = "Use simpler words.") {
  const a = { id: "ask" + asks.length, scope: "selection", action, instruction, quote: "Hello there.", context: "Hello there.", section: "1 · Hook (0:00)", createdAt: new Date().toISOString(), status: "waiting" };
  asks.push(a);
  const w = waiters.shift();
  if (w) { clearTimeout(w.timer); reply(w.id, { result: { asks: take(unseen()) } }); }
}

/* ---------- The agent ---------- */
let rpcId = 0;
async function mcp(method, params, { auth = token, origin, notification = false } = {}) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (origin) headers.Origin = origin;
  const body = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(notification ? {} : { id: ++rpcId }) };
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const toolText = (r) => r.body?.result?.content?.[0]?.text ?? "";

try {
  // The renew step mints nothing: without a pairing's key it is refused (TOOLS-586).
  const tokenGet = await fetch(`${BASE}/api/agent-token`);
  check(tokenGet.status === 405, "GET /api/agent-token gets 405", tokenGet.status);
  const tokenForeign = await renew(token, { Origin: "https://evil.example" });
  check(tokenForeign.status === 403, "POST /api/agent-token from another site gets 403", tokenForeign.status);
  const noKey = await renew(null);
  check(noKey.status === 401 && !("token" in (await noKey.json())), "POST /api/agent-token without a key gets 401 and no token", noKey.status);

  // A tab whose two keys don't belong together is refused.
  const other = newPairing();
  const mixed = await relayAnswer({ tabKey: pairing.tabKey, agentKey: other.agentKey });
  check(mixed !== "open", "a tab with keys from two pairings is refused", mixed);

  // Before any tab: the pairing is unknown, so the relay refuses it.
  const early = await mcp("tools/list");
  check(early.status === 401, "unknown token gets 401", early.status);
  const pendingCheck = await renew(token);
  const pendingBody = await pendingCheck.json();
  check(pendingCheck.status === 401 && pendingBody.pending === true && !pendingBody.blocked && !pendingBody.expired,
    "the check says a pairing no tab started yet is pending, so a bridge waits", JSON.stringify(pendingBody));
  const none = await mcp("tools/list", null, { auth: null });
  check(none.status === 401, "no token gets 401", none.status);
  const get = await fetch(`${BASE}/mcp`);
  check(get.status === 405, "GET /mcp gets 405", get.status);

  await tabConnect();
  check(ws.protocol === "script-editor", "relay answers with the script-editor subprotocol", ws.protocol);
  await sleep(200);

  const init = await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke-agent", version: "1.0" } });
  check(init.status === 200 && init.body.result?.protocolVersion === "2025-06-18", "initialize echoes the protocol version", JSON.stringify(init.body));
  check(init.body.result?.serverInfo?.name === "script-editor", "serverInfo is script-editor");
  const note = await mcp("notifications/initialized", null, { notification: true });
  check(note.status === 202, "notification gets 202", note.status);
  await sleep(200);
  check(received.agent?.name === "smoke-agent", "tab learns the agent's name", JSON.stringify(received.agent));

  const foreign = await mcp("tools/list", null, { origin: "https://evil.example" });
  check(foreign.status === 403, "foreign Origin is refused", foreign.status);

  const list = await mcp("tools/list");
  const names = list.body.result?.tools?.map((t) => t.name).sort().join(",");
  check(names === "answer_ask,answer_broll,get_script,list_asks,list_cues,list_scripts,mark_cue,open_script,set_script,sketch_shot,unmark_cue,upload_image,wait_for_asks", "tools/list has the thirteen tools (the cue tools since step P)", names);

  const script = await mcp("tools/call", { name: "get_script", arguments: {} });
  check(JSON.parse(toolText(script) || "{}").title === "Smoke", "get_script returns the tab's script", toolText(script));

  const waiting = mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 10 } });
  await sleep(700);
  makeAsk();
  const got = await waiting;
  const delivered = JSON.parse(toolText(got) || "{}").asks ?? [];
  check(delivered.length === 1 && delivered[0].id === "ask0" && delivered[0].quote === "Hello there.", "wait_for_asks returns the new ask", toolText(got));

  const answered = await mcp("tools/call", { name: "answer_ask", arguments: { askId: "ask0", kind: "replace", text: "Hi." } });
  check(!answered.body.result?.isError && toolText(answered).includes("the change is in the text now"), "answer_ask reaches the tab", toolText(answered));
  check(received.answers[0]?.text === "Hi.", "tab received the answer");

  const tooLong = await mcp("tools/call", { name: "answer_ask", arguments: { askId: "ask0", kind: "replace", text: "x".repeat(4001) } });
  check(tooLong.body.result?.isError === true, "over-long text is refused before the tab");

  const listed = await mcp("tools/call", { name: "list_asks", arguments: {} });
  check(JSON.parse(toolText(listed) || "{}").asks?.[0]?.status === "kept", "list_asks shows the replace as kept at once", toolText(listed));

  // A "Suggest B-roll" ask, answered with answer_broll.
  makeAsk("broll", "Suggest 1–3 B-roll shots for these lines with answer_broll.");
  const brollAsk = await mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 0 } });
  check(JSON.parse(toolText(brollAsk) || "{}").asks?.[0]?.action === "broll", "wait_for_asks returns the B-roll ask", toolText(brollAsk));
  const badQuote = await mcp("tools/call", { name: "answer_broll", arguments: { askId: "ask1", changes: [{ op: "add", kind: "broll", what: "A wave", quote: "Goodbye." }] } });
  check(badQuote.body.result?.isError === true && toolText(badQuote).includes("not in the spoken text"), "answer_broll: the tab refuses a quote that is not in the script", toolText(badQuote));
  const screenHow = await mcp("tools/call", { name: "answer_broll", arguments: { askId: "ask1", changes: [{ op: "add", kind: "screen", what: "Typing", how: "Phone", quote: "Hello there." }] } });
  check(screenHow.body.result?.isError === true && received.broll.length === 0, "answer_broll: a screen recording with how is refused before the tab", toolText(screenHow));
  const suggested = await mcp("tools/call", { name: "answer_broll", arguments: { askId: "ask1", changes: [{ op: "add", kind: "broll", what: "A friendly wave", how: "Stock clip", quote: "Hello there.", why: "Sets the tone" }], message: "One idea" } });
  check(!suggested.body.result?.isError && toolText(suggested) === "Shown to the person. They choose Keep or Undo per change.", "answer_broll reaches the tab", toolText(suggested));
  check(received.broll[0]?.changes?.[0]?.what === "A friendly wave", "tab received the B-roll changes");
  const listed2 = await mcp("tools/call", { name: "list_asks", arguments: {} });
  check(JSON.parse(toolText(listed2) || "{}").asks?.[1]?.answer?.changes?.[0]?.state === "waiting", "list_asks shows each B-roll change's state", toolText(listed2));

  // A "Find links" ask, answered with kind "links" (step G).
  makeAsk("links", "Find the tools, sites and sources this text mentions and link each one to its official page.");
  const linksAsk = await mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 0 } });
  check(JSON.parse(toolText(linksAsk) || "{}").asks?.[0]?.action === "links", "wait_for_asks returns the Find links ask", toolText(linksAsk));
  const before = received.answers.length;
  for (const [label, url] of [["javascript:", "javascript:alert(1)"], ["data:", "data:text/html,hi"], ["an address without https://", "example.com"]]) {
    const bad = await mcp("tools/call", { name: "answer_ask", arguments: { askId: "ask2", kind: "links", links: [{ quote: "Hello", url }] } });
    check(bad.body.result?.isError === true && received.answers.length === before, `answer_ask links: ${label} is refused before the tab`, toolText(bad));
  }
  const many = await mcp("tools/call", { name: "answer_ask", arguments: { askId: "ask2", kind: "links", links: Array(31).fill({ quote: "Hello", url: "https://example.com" }) } });
  check(many.body.result?.isError === true && toolText(many).includes("At most 30"), "answer_ask links: more than 30 are refused before the tab", toolText(many));
  const linked = await mcp("tools/call", { name: "answer_ask", arguments: { askId: "ask2", kind: "links", links: [{ quote: "Hello", url: "https://example.com/hello" }, { quote: "Goodbye", url: "https://example.com/bye" }] } });
  check(!linked.body.result?.isError && toolText(linked).startsWith("Done: 1 link is in the text now.") && toolText(linked).includes("Skipped: \"Goodbye\""), "answer_ask links reaches the tab, with the skipped quote listed back", toolText(linked));
  check(received.answers.at(-1)?.links?.[0]?.url === "https://example.com/hello", "tab received the links");
  const listed3 = await mcp("tools/call", { name: "list_asks", arguments: {} });
  const linksListed = JSON.parse(toolText(listed3) || "{}").asks?.[2];
  check(linksListed?.status === "kept" && linksListed?.answer?.kind === "links", "list_asks shows the links as kept at once", toolText(listed3));

  const quiet = await mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 1 } });
  check(toolText(quiet).includes("No asks yet"), "wait_for_asks says no asks yet after its wait", toolText(quiet));

  // A second tab takes over; the first is closed with 4001.
  const first = ws;
  const closed = new Promise((r) => first.addEventListener("close", (e) => r(e.code)));
  await tabConnect();
  check((await Promise.race([closed, sleep(3000).then(() => "none")])) === 4001, "an older tab is closed with 4001");

  // The renew step answers while the pairing lives.
  const renewed = await renew(token);
  const renewedBody = await renewed.json();
  check(renewed.status === 200 && renewedBody.ok === true && renewedBody.expiresAt > Date.now(), "the renew step answers 200 with the pairing's end", JSON.stringify(renewedBody));

  // Disconnect: the tab revokes the pairing, then the agent is refused and told so.
  ws.send(JSON.stringify({ type: "revoke" }));
  await sleep(400);
  const after = await mcp("tools/list");
  check(after.status === 401 && after.body?.error?.data?.blocked === true, "a revoked pairing gets 401, marked blocked", JSON.stringify(after.body));
  const renewAfter = await renew(token);
  check(renewAfter.status === 401 && (await renewAfter.json()).blocked === true, "the renew step says a revoked pairing is blocked", renewAfter.status);
  const reopened = await relayAnswer(pairing);
  check(reopened === 4003, "a revoked pairing stays refused for a new tab", reopened);

  // No tab connected: tools say the editor is not open.
  const second = newPairing();
  const token2 = second.agentKey;
  const ws2 = new WebSocket(`${WS_BASE}/api/relay`, protocols(second));
  await new Promise((r) => ws2.addEventListener("open", r));
  ws2.close();
  await sleep(400);
  const r2 = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token2}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_script", arguments: {} } }) });
  const b2 = await r2.json();
  check(b2.result?.isError && b2.result.content[0].text.startsWith("The script editor is not open"), "with no tab, tools say the editor is not open", JSON.stringify(b2));
} catch (e) {
  console.log("FAIL", e?.message || e);
  failures++;
} finally {
  try { ws?.close(); } catch { /* closed */ }
}
console.log(`RESULT: ${failures ? "fail" : "ok"} smoke`);
process.exit(failures ? 1 : 0);
