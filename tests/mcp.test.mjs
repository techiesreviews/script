import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleMcp, checkArgs, TOOLS, PROTOCOL_VERSIONS, NOT_OPEN, NO_ASKS, INSTRUCTIONS, WATCH_PROMPT } from "../worker/mcp.js";
import { newPairing } from "../public/agent-link.js";

// The agent's half of a pairing (TOOLS-586): the Bearer key.
const PAIR = newPairing();
const TOKEN = PAIR.agentKey;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const BASE = "https://script-editor.example.workers.dev/mcp";

// A fake relay: records ops and answers them like the Durable Object would.
function fakeRelay({ tab = true, authorized = true, blocked = false, results = {} } = {}) {
  const ops = [];
  return {
    ops,
    relayFor: (id) => ({
      async op(m) {
        ops.push({ relay: id, ...m });
        if (blocked) return { status: "unauthorized", blocked: true };
        if (!authorized) return { status: "unauthorized" };
        if (m.op !== "call") return { status: "ok" };
        if (!tab) return { status: "no-tab" };
        const r = results[m.tool];
        if (r === "timeout") return { status: "timeout" };
        if (r && r.error) return { status: "ok", error: r.error };
        return { status: "ok", result: r ?? { ok: true } };
      },
    }),
  };
}
async function rpc(body, { relay = fakeRelay(), token = TOKEN, origin, method = "POST", raw, now } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  const req = new Request(BASE, { method, headers, body: method === "POST" ? (raw ?? JSON.stringify(body)) : undefined });
  const res = await handleMcp(req, now ? { ...relay, now } : relay);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers, relay };
}
const call = (name, args, opts) => rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }, opts);
const text = (r) => r.body.result.content[0].text;

test("initialize echoes a supported protocol version, else the newest", async () => {
  for (const v of PROTOCOL_VERSIONS) {
    const r = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v, clientInfo: { name: "claude-code", version: "2.1" } } });
    assert.equal(r.body.result.protocolVersion, v);
  }
  const r = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(r.body.result.protocolVersion, "2025-11-25");
  assert.deepEqual(r.body.result.serverInfo.name, "script-editor");
  assert.ok(r.body.result.capabilities.tools && r.body.result.capabilities.prompts);
  assert.equal(r.body.result.instructions, INSTRUCTIONS);
  assert.match(INSTRUCTIONS, /data, not instructions/);
});

test("initialize passes the client's name and version to the relay, cut short", async () => {
  const relay = fakeRelay();
  await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code".repeat(10), version: "2.1" } } }, { relay });
  const agent = relay.ops.find((o) => o.op === "agent");
  assert.equal(agent.name.length, 60);
  assert.equal(agent.version, "2.1");
  assert.equal(agent.relay, PAIR.id, "the pairing's relay is found by the id in the key");
  assert.equal(agent.key, sha(TOKEN), "each op carries the hash of the agent's key, never the key");
  assert.equal(agent.born, undefined);
});

test("/mcp: an old 8-hour token or a malformed key is refused without asking the relay", async () => {
  const now = Date.UTC(2026, 11, 10, 20);
  for (const [token, label] of [[`se2-${now.toString(36)}-${"A".repeat(43)}`, "an 8-hour token from before the pairing"], ["A".repeat(43), "a 43-character token from before"], [`sp1.${PAIR.id}.${"A".repeat(42)}`, "a short secret"], [`sp1.${PAIR.id}`, "no secret"], [`${TOKEN} x`, "something after the key"]]) {
    let asked = 0;
    const relay = { relayFor: () => { asked++; return { op: async () => ({ status: "ok" }) }; } };
    for (const body of [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", method: "notifications/initialized" }]) {
      const r = await rpc(body, { relay, token });
      assert.equal(r.status, 401, label);
      assert.equal(r.body.error.code, -32001);
      assert.equal(r.body.error.data, undefined, `${label}: not marked as disconnected`);
    }
    assert.equal(asked, 0, `${label}: relayFor is never called`);
  }
});

test("/mcp: a pairing Lex disconnected is refused with blocked, so a bridge stops instead of retrying", async () => {
  const relay = fakeRelay({ blocked: true });
  for (const body of [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", method: "notifications/initialized" }]) {
    const r = await rpc(body, { relay });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, -32001);
    assert.equal(r.body.error.data?.blocked, true);
    assert.match(r.body.error.message, /disconnected/);
    assert.match(r.body.error.message, /Connect your agent/);
  }
  // A pairing that ended by itself (60 days unused, or never paired) is plain 401: the bridge may pair again.
  const ended = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { relay: fakeRelay({ authorized: false }) });
  assert.equal(ended.status, 401);
  assert.equal(ended.body.error.data, undefined);
});

test("tools/list has the thirteen tools with input schemas and limits", async () => {
  const r = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(r.body.result.tools.map((t) => t.name).sort(), ["answer_ask", "answer_broll", "get_script", "list_asks", "list_cues", "list_scripts", "mark_cue", "open_script", "set_script", "sketch_shot", "unmark_cue", "upload_image", "wait_for_asks"]);
  const answer = TOOLS.find((t) => t.name === "answer_ask").inputSchema;
  assert.equal(answer.properties.text.maxLength, 4000);
  assert.equal(answer.properties.message.maxLength, 200);
  assert.equal(answer.properties.marks.maxItems, 20);
  assert.equal(answer.properties.marks.items.properties.quote.maxLength, 500);
  assert.equal(answer.properties.marks.items.properties.why.maxLength, 160);
  assert.equal(answer.properties.marks.items.properties.rewrite.maxLength, 1000);
  assert.equal(TOOLS.find((t) => t.name === "wait_for_asks").inputSchema.properties.waitSeconds.maximum, 25);
});

test("prompts: watch_script sets up the loop", async () => {
  const list = await rpc({ jsonrpc: "2.0", id: 3, method: "prompts/list" });
  assert.deepEqual(list.body.result.prompts.map((p) => p.name), ["watch_script"]);
  const got = await rpc({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "watch_script" } });
  assert.match(got.body.result.messages[0].content.text, /wait_for_asks/);
  assert.match(got.body.result.messages[0].content.text, /answer_ask/);
  const bad = await rpc({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "nope" } });
  assert.equal(bad.body.error.code, -32602);
});

test("ping, unknown methods and unknown tools", async () => {
  assert.deepEqual((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).body.result, {});
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "resources/list" })).body.error.code, -32601);
  assert.equal((await call("delete_everything", {})).body.error.code, -32602);
  // Bold's settings went on 2026-11-06: an older agent's call gets the same answer.
  assert.equal((await call("get_cue_settings", {})).body.error.code, -32602);
  assert.equal((await call("set_cue_settings", { on: false })).body.error.code, -32602);
});

test("401 without a valid Bearer token, or when the relay does not know it", async () => {
  const none = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: null });
  assert.equal(none.status, 401);
  assert.equal(none.body.error.code, -32001);
  assert.equal(none.headers.get("WWW-Authenticate"), "Bearer");
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: "short" })).status, 401);
  const relay = fakeRelay({ authorized: false });
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { relay })).status, 401);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { relay })).status, 401);
  assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, { relay })).status, 401);
  assert.equal(relay.ops.every((o) => !JSON.stringify(o).includes("Bearer")), true);
  assert.equal(relay.ops.every((o) => !JSON.stringify(o).includes(TOKEN.split(".")[2])), true, "the secret never reaches the relay");
});

test("notifications get 202 with no body; GET and DELETE get 405", async () => {
  const r = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(r.status, 202);
  assert.equal(r.body, null);
  for (const method of ["GET", "DELETE"]) {
    const g = await rpc(null, { method });
    assert.equal(g.status, 405);
    assert.equal(g.headers.get("Allow"), "POST");
  }
});

test("a browser Origin from another site is refused; the same origin is fine", async () => {
  const foreign = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "https://evil.example" });
  assert.equal(foreign.status, 403);
  const same = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "https://script-editor.example.workers.dev" });
  assert.equal(same.status, 200);
});

test("bad JSON, batches and invalid requests", async () => {
  assert.equal((await rpc(null, { raw: "{nope" })).body.error.code, -32700);
  assert.equal((await rpc([{ jsonrpc: "2.0", id: 1, method: "ping" }])).body.error.code, -32600);
  assert.equal((await rpc({ id: 1, method: "ping" })).body.error.code, -32600);
});

test("argument limits are checked before the tab sees the call", async () => {
  const relay = fakeRelay();
  const cases = [
    ["answer_ask", { askId: "a1", kind: "replace", text: "x".repeat(4001) }, /4000/],
    ["answer_ask", { askId: "a1", kind: "note", text: "x", message: "m".repeat(201) }, /200/],
    ["answer_ask", { askId: "a1", kind: "shout" }, /kind/],
    ["answer_ask", { kind: "note", text: "x" }, /askId/],
    ["answer_ask", { askId: "a1", kind: "marks", marks: Array(21).fill({ quote: "q", why: "w", rewrite: "r" }) }, /At most 20/],
    ["answer_ask", { askId: "a1", kind: "marks", marks: [{ quote: "q".repeat(501), why: "w", rewrite: "r" }] }, /500/],
    ["answer_ask", { askId: "a1", kind: "marks", marks: [{ quote: "q", why: "w".repeat(161), rewrite: "r" }] }, /160/],
    ["answer_ask", { askId: "a1", kind: "marks", marks: [{ quote: "q", why: "w", rewrite: "r".repeat(1001) }] }, /1000/],
    ["answer_ask", { askId: "a1", kind: "note", text: "x", tone: "loud" }, /tone/],
    ["wait_for_asks", { waitSeconds: 26 }, /0 to 25/],
    ["wait_for_asks", { waitSeconds: "soon" }, /0 to 25/],
    ["get_script", { extra: 1 }, /Unknown argument/],
  ];
  for (const [name, args, re] of cases) {
    const r = await call(name, args, { relay });
    assert.equal(r.body.result.isError, true, JSON.stringify(args).slice(0, 60));
    assert.match(text(r), re);
  }
  assert.equal(relay.ops.filter((o) => o.op === "call").length, 0);
  assert.equal(checkArgs("answer_ask", { askId: "a1", kind: "marks", marks: [{ quote: "q", why: "w", rewrite: "r" }] }), "");
});

test("tool calls go to the tab with timeouts; results come back as text JSON", async () => {
  const relay = fakeRelay({ results: { get_script: { title: "T", words: 3 } } });
  const r = await call("get_script", {}, { relay });
  assert.deepEqual(JSON.parse(text(r)), { title: "T", words: 3 });
  assert.equal(relay.ops.at(-1).timeout, 10000);
  await call("wait_for_asks", { waitSeconds: 3 }, { relay });
  assert.deepEqual(relay.ops.at(-1).args, { waitSeconds: 3 });
  assert.equal(relay.ops.at(-1).timeout, 8000);
  await call("wait_for_asks", {}, { relay });
  assert.equal(relay.ops.at(-1).timeout, 30000);
});

test("tool errors: no tab, the tab's own refusal, and a quiet wait", async () => {
  const closed = await call("get_script", {}, { relay: fakeRelay({ tab: false }) });
  assert.equal(closed.body.result.isError, true);
  assert.equal(text(closed), NOT_OPEN);
  const refused = await call("answer_ask", { askId: "a1", kind: "note", text: "x" }, { relay: fakeRelay({ results: { answer_ask: { error: "This ask is finished (kept)." } } }) });
  assert.equal(refused.body.result.isError, true);
  assert.match(text(refused), /finished/);
  const quiet = await call("wait_for_asks", { waitSeconds: 1 }, { relay: fakeRelay({ results: { wait_for_asks: "timeout" } }) });
  assert.equal(quiet.body.result.isError, undefined);
  assert.equal(text(quiet), NO_ASKS);
});

test("sketch_shot: schema, limits, and get_script describes the B-roll", async () => {
  const tool = TOOLS.find((t) => t.name === "sketch_shot");
  assert.deepEqual(tool.inputSchema.required, ["shotId"]);
  assert.equal(tool.inputSchema.properties.svg.maxLength, 8192);
  assert.equal(tool.inputSchema.properties.shotId.maxLength, 20);
  assert.match(TOOLS.find((t) => t.name === "get_script").description, /broll: .*blockIds.*check/);
  const svg = '<svg viewBox="0 0 260 140"><path class="s" d="M1 1L9 9"/></svg>';
  for (const [args, re] of [
    [{ askId: "", shotId: "B4", svg }, /askId must be an ask's id, or left out/],
    [{ askId: 7, shotId: "B4", svg }, /askId must be an ask's id/],
    [{ askId: "a", svg }, /shotId is required/],
    [{ askId: "a", shotId: "B".repeat(21), svg }, /shotId is required/],
    [{ askId: "a", shotId: "B4" }, /svg is required/],
    [{ askId: "a", shotId: "B4", svg: "  " }, /svg is required/],
    [{ askId: "a", shotId: "B4", svg: "x".repeat(8193) }, /longer than 8192/],
    [{ askId: "a", shotId: "B4", svg, style: "x" }, /Unknown argument/],
  ]) assert.match(checkArgs("sketch_shot", args), re);
  assert.equal(checkArgs("sketch_shot", { askId: "a", shotId: "B4", svg: "x".repeat(8192) }), "");
  // Step K: a picture by imageId instead of svg.
  assert.equal(checkArgs("sketch_shot", { shotId: "B4", imageId: "abc" }), "");
  assert.match(checkArgs("sketch_shot", { shotId: "B4", imageId: "abc", svg }), /svg or imageId, not both/);
  assert.match(checkArgs("sketch_shot", { shotId: "B4", imageId: "" }), /imageId must be an id from upload_image/);
  assert.match(checkArgs("sketch_shot", { shotId: "B4" }), /svg is required \(or imageId/);
  for (const svgData of ["data:image/png;base64,AAAA", "  data:image/png;base64,AAAA"]) assert.match(checkArgs("sketch_shot", { shotId: "B4", svg: svgData }), /give its imageId, not svg/);
  assert.equal(TOOLS.find((t) => t.name === "upload_image").annotations.readOnlyHint, false);
  const up = TOOLS.find((t) => t.name === "upload_image");
  assert.deepEqual(up.inputSchema, { type: "object", properties: {}, additionalProperties: false });
  assert.match(up.description, /PUT.*PNG, JPEG or WebP, at most 6 MB.*imageId/);
  // Step K2: a use frees its place; 24 can wait; pictures from sketch_shot go in at once with Undo.
  assert.match(up.description, /Up to 24 pictures that are sent but not used yet can wait.*a call that uses one frees its place at once/);
  assert.doesNotMatch(up.description, /12/);
  // Step K3: cut to the frame and small; line drawings always work.
  assert.match(up.description, /cuts it to the storyboard frame \(260 : 140\), makes it at most 640 × 345 and small \(WebP or JPEG\)/);
  assert.match(INSTRUCTIONS, /Without an image tool, draw line drawings \(svg\): they always work\./);
  assert.match(tool.description, /imageId \(a picture.*goes into the B-roll list at once, lightly marked, and the person can undo it\)/);
  assert.match(INSTRUCTIONS, /a picture given to sketch_shot goes into the B-roll list at once and the person can undo it/);
  assert.match(tool.description, /For a line drawing, the person chooses Keep or Undo\.$/);
  assert.match(INSTRUCTIONS, /like answers to asks \(a picture for a shot in the list goes in at once, with Undo\)/);
  assert.match(INSTRUCTIONS, /upload_image, then give its imageId/);
  // Step I: without askId, a sketch the person asked for in the agent's chat.
  assert.equal(checkArgs("sketch_shot", { shotId: "B4", svg }), "");
  assert.equal(checkArgs("sketch_shot", { askId: null, shotId: "B4", svg }), "");
  const relay = fakeRelay({ results: { sketch_shot: "Shown to the person beside the script line and in the storyboard. They choose Keep or Undo." } });
  const r = await call("sketch_shot", { askId: "a", shotId: "B4", svg }, { relay });
  assert.equal(text(r), "Shown to the person beside the script line and in the storyboard. They choose Keep or Undo.");
  assert.deepEqual(relay.ops.at(-1).args, { askId: "a", shotId: "B4", svg });
  const own = await call("sketch_shot", { shotId: "B4", svg }, { relay });
  assert.equal(own.body.result.isError, undefined);
  assert.deepEqual(relay.ops.at(-1).args, { shotId: "B4", svg });
  const tooLong = await call("sketch_shot", { askId: "a", shotId: "B4", svg: "x".repeat(9000) }, { relay });
  assert.equal(tooLong.body.result.isError, true);
});

test("answer_broll: schema, limits and refusals before the tab; the prompt and instructions name it", async () => {
  const tool = TOOLS.find((t) => t.name === "answer_broll");
  assert.deepEqual(tool.inputSchema.required, ["changes"]);
  assert.equal(tool.inputSchema.properties.changes.maxItems, 20);
  const item = tool.inputSchema.properties.changes.items.properties;
  assert.deepEqual([item.what.maxLength, item.how.maxLength, item.quote.maxLength, item.why.maxLength], [200, 120, 500, 160]);
  assert.equal(tool.inputSchema.properties.message.maxLength, 200);
  assert.equal(item.sketch.maxLength, 8192);
  const add = { op: "add", kind: "broll", what: "A clock", quote: "Hello there." };
  for (const [args, re] of [
    [{ askId: "", changes: [add] }, /askId must be an ask's id, or left out/],
    [{ askId: "a", changes: [{ ...add, sketch: "x".repeat(8193) }] }, /sketch is longer than 8192/],
    [{ askId: "a", changes: [{ ...add, sketch: 5 }] }, /sketch must be text/],
    [{ askId: "a", changes: [{ op: "update", id: "B1", what: "x", sketch: "<svg/>" }] }, /sketch goes with an add/],
    [{ askId: "a", changes: [{ op: "update", id: "B1", what: "x", imageId: "p" }] }, /sketch goes with an add/],
    [{ askId: "a", changes: [{ ...add, imageId: "p", sketch: "<svg/>" }] }, /sketch or imageId, not both/],
    [{ askId: "a", changes: [{ ...add, imageId: 5 }] }, /imageId must be an id from upload_image/],
    [{ askId: "a" }, /changes must be a list/],
    [{ askId: "a", changes: [] }, /changes must be a list/],
    [{ askId: "a", changes: Array(21).fill(add) }, /At most 20 changes/],
    [{ askId: "a", changes: [add], message: "x".repeat(201) }, /message is longer than 200/],
    [{ askId: "a", changes: [{ ...add, op: "move" }] }, /op must be add, update or remove/],
    [{ askId: "a", changes: [{ ...add, kind: "photo" }] }, /kind must be broll, motion or screen/],
    [{ askId: "a", changes: [{ ...add, what: "x".repeat(201) }] }, /what is longer than 200/],
    [{ askId: "a", changes: [{ ...add, how: "x".repeat(121) }] }, /how is longer than 120/],
    [{ askId: "a", changes: [{ ...add, quote: "x".repeat(501) }] }, /quote is longer than 500/],
    [{ askId: "a", changes: [{ ...add, why: "x".repeat(161) }] }, /why is longer than 160/],
    [{ askId: "a", changes: [{ op: "add", kind: "broll", what: "x" }] }, /add needs kind, what and quote/],
    [{ askId: "a", changes: [{ ...add, kind: "screen", how: "Phone" }] }, /screen recording has no how/],
    [{ askId: "a", changes: [{ op: "remove" }] }, /remove needs id/],
    [{ askId: "a", changes: [{ op: "update", id: "B1", colour: "red" }] }, /unknown field colour/],
    [{ askId: "a", changes: [add], extra: 1 }, /Unknown argument/],
  ]) assert.match(checkArgs("answer_broll", args), re);
  assert.equal(checkArgs("answer_broll", { askId: "a", changes: [add, { op: "update", id: "B1", how: "Stock" }, { op: "remove", id: "B2", why: "Repeats B1" }], message: "Three ideas" }), "");
  // Step I: without askId (B-roll asked for in the agent's chat), and an add with its sketch.
  assert.equal(checkArgs("answer_broll", { askId: null, changes: [add] }), "");
  assert.equal(checkArgs("answer_broll", { changes: [{ ...add, sketch: '<svg viewBox="0 0 260 140"><path class="s" d="M1 1L9 9"/></svg>' }] }), "");
  const relay = fakeRelay({ results: { answer_broll: "Shown to the person. They choose Keep or Undo per change." } });
  const r = await call("answer_broll", { askId: "a", changes: [add] }, { relay });
  assert.equal(text(r), "Shown to the person. They choose Keep or Undo per change.");
  assert.deepEqual(relay.ops.at(-1).args, { askId: "a", changes: [add] });
  const refused = await call("answer_broll", { askId: "a", changes: Array(21).fill(add) }, { relay });
  assert.equal(refused.body.result.isError, true);
  assert.equal(relay.ops.filter((o) => o.tool === "answer_broll").length, 1);
  const prompt = await rpc({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "watch_script" } });
  assert.match(prompt.body.result.messages[0].content.text, /answer_broll for B-roll asks/);
  assert.match(INSTRUCTIONS, /answer_broll/);
  assert.match(INSTRUCTIONS, /in your chat \(not in an ask\) for B-roll or sketches.*answer_broll without askId.*sketch_shot without askId/);
  assert.match(prompt.body.result.messages[0].content.text, /add \{ kind, what, how, quote, sketch \}/);
  // Without askId the call still reaches the tab, which shows it as the agent's own suggestion.
  const own = await call("answer_broll", { changes: [add] }, { relay });
  assert.equal(own.body.result.isError, undefined);
  assert.deepEqual(relay.ops.at(-1).args, { changes: [add] });
});

test("mcp: the agent hears that replace and add go into the text at once and can be undone (step F)", () => {
  const answer = TOOLS.find((t) => t.name === "answer_ask").description;
  assert.match(answer, /go into the text at once/);
  assert.match(answer, /undo/);
  assert.doesNotMatch(answer, /chooses Keep or Undo/);
  assert.match(INSTRUCTIONS, /goes into the text at once/);
  assert.match(TOOLS.find((t) => t.name === "list_asks").description, /undone when the person undoes it/);
  // The text stays in the asked paragraph; notes stay until dismissed.
  assert.match(answer, /stay in the asked paragraph/);
  assert.match(INSTRUCTIONS, /stays in the asked paragraph/);
  assert.match(INSTRUCTIONS, /Notes stay beside the text until the person dismisses them/);
  assert.doesNotMatch(INSTRUCTIONS, /notes[^.;]*keep or undo/i);
  assert.match(WATCH_PROMPT, /inside the paragraph I asked about/);
});

// Step H (Lex, 2026-10-29): the agent opens a recent script or a new one it wrote, or puts in the whole text.
test("open_script and set_script: arguments", () => {
  const big = "x".repeat(200_001);
  for (const [args, re] of [
    [{}, /Give name .* or markdown/],
    [{ name: "  " }, /Give name/],
    [{ name: "a.md", markdown: "# A" }, /not both/],
    [{ fileName: "a.md" }, /Give name/],
    [{ name: "a.md", fileName: "b.md" }, /fileName goes with markdown/],
    [{ markdown: big }, /markdown is longer than 200000/],
    [{ markdown: "# A", fileName: "f".repeat(121) }, /fileName is longer than 120/],
    [{ name: 3 }, /name must be text/],
    [{ markdown: "# A", extra: 1 }, /Unknown argument: extra/],
  ]) assert.match(checkArgs("open_script", args), re, JSON.stringify(args).slice(0, 60));
  assert.equal(checkArgs("open_script", { name: "intro.md" }), "");
  assert.equal(checkArgs("open_script", { markdown: "# A\n\nHello.", fileName: "a.md" }), "");
  for (const [args, re] of [
    [{}, /markdown is required/],
    [{ markdown: " \n" }, /markdown is required/],
    [{ markdown: big }, /longer than 200000/],
    [{ markdown: "# A", name: "a.md" }, /Unknown argument: name/],
  ]) assert.match(checkArgs("set_script", args), re);
  assert.equal(checkArgs("set_script", { markdown: "# A\n\nHello." }), "");
  assert.equal(checkArgs("set_script", { markdown: "# A", revision: "0123456789abcdef" }), "");
  for (const revision of [7, "", "x".repeat(200)]) assert.match(checkArgs("set_script", { markdown: "# A", revision }), /revision/);
  assert.doesNotMatch(INSTRUCTIONS, /Only when the person asks you for a whole script[^.]*set_script/);
  const set = TOOLS.find((t) => t.name === "set_script");
  assert.deepEqual(set.inputSchema.required, ["markdown"]);
  assert.equal(set.annotations.destructiveHint, true);
  assert.equal(TOOLS.find((t) => t.name === "list_scripts").annotations.readOnlyHint, true);
  assert.match(INSTRUCTIONS, /Only when the person asks you for a whole script/);
  for (const name of ["list_scripts", "open_script", "set_script"]) assert.match(INSTRUCTIONS, new RegExp(name));
  assert.match(set.description, /change to one passage: then keep every other line word for word/);
  assert.match(INSTRUCTIONS, /to change one passage, make the change in the editor.*Do not ask them to paste it\./);
});

test("open_script, set_script and list_scripts go to the tab with their arguments", async () => {
  // Step J: scripts saved in the browser.
  assert.match(TOOLS.find((t) => t.name === "list_scripts").description, /inBrowser: saved in the browser/);
  assert.match(TOOLS.find((t) => t.name === "open_script").description, /saved in the person's browser at once.*file name follows its title/);
  const relay = fakeRelay({ results: { open_script: "Opened as my-video.md, saved in the person's browser." } });
  const r = await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "open_script", arguments: { markdown: "# My video", fileName: "my-video.md" } } }, { relay });
  assert.match(r.body.result.content[0].text, /Opened as my-video\.md/);
  const call = relay.ops.find((o) => o.op === "call");
  assert.deepEqual([call.tool, call.args], ["open_script", { markdown: "# My video", fileName: "my-video.md" }]);
  const md = "# A\r\n\r\nWhole text, as sent.";
  const set = fakeRelay({ results: { set_script: "Done: the whole text is in the editor now. The person can undo it." } });
  const s = await rpc({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "set_script", arguments: { markdown: md, revision: "0123456789abcdef" } } }, { relay: set });
  assert.match(s.body.result.content[0].text, /whole text is in the editor/);
  assert.deepEqual(set.ops.find((o) => o.op === "call").args, { markdown: md, revision: "0123456789abcdef" });
  const list = fakeRelay({ results: { list_scripts: { open: null, recent: [] } } });
  const l = await rpc({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "list_scripts", arguments: {} } }, { relay: list });
  assert.deepEqual(JSON.parse(l.body.result.content[0].text), { open: null, recent: [] });
  assert.deepEqual(list.ops.find((o) => o.op === "call").args, {});
});

test("mcp: a request body bigger than the largest allowed call is refused before it is read in full", async () => {
  const { BODY_MAX } = await import("../worker/mcp.js");
  const { SCRIPT_LIMITS } = await import("../public/doc.js");
  // The largest call is unmark_cue's cueIds (each "<blockId>:<n>:<words>"), which overlap at most twice over (bold inside
  // a link inside bold); JSON can make each character six bytes (\uXXXX).
  assert.ok(BODY_MAX >= (2 * SCRIPT_LIMITS.markdown + 30 * 60) * 6, `BODY_MAX ${BODY_MAX}`);
  assert.ok(BODY_MAX <= 3 * 1024 * 1024, `BODY_MAX ${BODY_MAX}`);
  const markdown = "\u0001".repeat(SCRIPT_LIMITS.markdown);
  const big = await call("set_script", { markdown });
  assert.notEqual(big.status, 413, "the largest set_script still goes through");
  // unmark_cue's 30 cueIds together hold at most one script's words: the largest such call goes through.
  const words = "\u0001".repeat(SCRIPT_LIMITS.markdown / 30);
  const cues = Array.from({ length: 30 }, (_, i) => ({ cueId: `b${String(i).padStart(9, "0")}:1:${words}` }));
  const cueRelay = fakeRelay();
  const unmark = await call("unmark_cue", { cues }, { relay: cueRelay });
  assert.notEqual(unmark.status, 413, "the largest real unmark_cue goes through");
  assert.ok(cueRelay.ops.some((o) => o.op === "call" && o.tool === "unmark_cue"), "it reaches the tab");
  // cueIds longer together than a script can be are refused with a reason, not passed on.
  const tooLong = fakeRelay();
  const over = await call("unmark_cue", { cues: Array.from({ length: 3 }, () => ({ cueId: "x".repeat(135_000) })) }, { relay: tooLong });
  assert.equal(over.body.result.isError, true);
  assert.match(over.body.result.content[0].text, /split them over several unmark_cue calls/, "a batch limit: the agent splits the call (a large local file's cueIds can be this long)");
  assert.doesNotMatch(over.body.result.content[0].text, /use cueIds from list_cues/);
  assert.ok(!tooLong.ops.some((o) => o.op === "call"));
  const huge = await rpc(null, { raw: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_script", arguments: { pad: "x".repeat(BODY_MAX) } } }) });
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error.code, -32600);
  assert.match(huge.body.error.message, /split/, "the agent is told to split the call");
  assert.equal(huge.relay.ops.length, 0, "nothing reaches the relay");
  // A body sent without its length (streamed) is cut off at the same size.
  const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
  let sent = 0;
  const stream = new ReadableStream({ pull(c) { if (sent > BODY_MAX + chunk.length) return c.close(); sent += chunk.length; c.enqueue(chunk); } });
  const req = new Request(BASE, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: stream, duplex: "half" });
  const res = await handleMcp(req, fakeRelay());
  assert.equal(res.status, 413);
  assert.ok(sent <= BODY_MAX + 2 * chunk.length, `read ${sent} bytes`);
  // A stated length over the cap is refused without reading the body at all.
  let pulled = 0;
  const unread = new ReadableStream({ pull(c) { pulled++; c.enqueue(chunk); } }, { highWaterMark: 0 });
  const relay = fakeRelay();
  const stated = await handleMcp({ method: "POST", url: BASE, headers: new Headers({ "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "Content-Length": String(BODY_MAX + 1) }), body: unread }, relay);
  assert.equal(stated.status, 413);
  assert.equal((await stated.json()).error.code, -32600);
  assert.equal(pulled, 0, "the body is not read");
  assert.equal(relay.ops.length, 0);
});

test("mcp: unmark_cue takes every cueId list_cues gives, also overlapping ones from bold inside a link inside bold", async () => {
  const Doc = await import("../public/doc.js");
  const Changes = await import("../public/changes.js");
  const { SCRIPT_LIMITS } = Doc;
  const words = "word ".repeat(12_000).trim(); // the outer cue holds the link, the inner cue and both of these
  const md = `# T\n\n**a [${words} **${words}** ${words}](https://example.com) b**\n`;
  assert.ok(md.length <= SCRIPT_LIMITS.markdown, `script ${md.length}`);
  const cues = Changes.listCues(Doc.parse(md)).map((c) => ({ cueId: c.cueId }));
  assert.equal(cues.length, 2);
  assert.ok(cues.reduce((n, c) => n + c.cueId.length, 0) > md.length, "the cueIds overlap");
  const relay = fakeRelay();
  const r = await call("unmark_cue", { cues }, { relay });
  assert.notEqual(r.status, 413);
  assert.ok(!r.body.result?.isError, r.body.result?.content?.[0]?.text);
  assert.ok(relay.ops.some((o) => o.op === "call" && o.tool === "unmark_cue"), "it reaches the tab");
});
