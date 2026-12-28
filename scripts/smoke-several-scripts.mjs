#!/usr/bin/env node
// Browser check for TOOLS-358 (several scripts): while the person writes one script, their agent answers an ask in
// another. Real typing and clicks over CDP, at 1280 px and at 390 px (a phone), with the agent played over /mcp.
// The scripts are made up and live in the browser's private file system of a fresh profile.
// Start the Worker with its assets first (`npx --yes wrangler@4 dev --port <port>`) and a headless Chrome, then:
//   node scripts/smoke-several-scripts.mjs <base URL> <Chrome debugging port> [screenshot folder]
// Its traffic goes to the base URL and the debugging port only.
import { mkdirSync, writeFileSync } from "node:fs";
import { newPairing } from "../public/agent-link.js";
import { attach, connectChrome, pressAt, untilOn } from "./lib/cdp.mjs";

const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const PORT = process.argv[3] || "9222";
const SHOTS = process.argv[4] || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "ok" : "FAIL"} ${label}${extra !== "" && !ok ? ` (${extra})` : ""}`);
  if (!ok) failures++;
};

const { cdp, send } = await connectChrome(PORT);
cdp.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.method === "Page.javascriptDialogOpening" && m.sessionId) send("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => {});
});
const STUBS = `(() => {
  window.__errors = [];
  addEventListener("error", (e) => window.__errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason?.message || e.reason)));
  document.addEventListener("securitypolicyviolation", (e) => window.__errors.push("CSP " + e.violatedDirective + " " + (e.blockedURI || "inline")));
  // Files on the computer stand in as folders of a "disk" folder in the private file system: __pick is "folder/name".
  window.__pick = null;
  window.showOpenFilePicker = async () => {
    if (!window.__pick) throw new DOMException("", "AbortError");
    const [dir, name] = window.__pick.split("/");
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true });
    return [await (await disk.getDirectoryHandle(dir, { create: true })).getFileHandle(name, { create: true })];
  };
})();`;

// A tab in a fresh profile, or a second tab in the profile of another (`context`: that tab's `page.context`).
async function openTab(width, height, extra = "", context = null) {
  const { browserContextId } = context ? { browserContextId: context } : await send("Target.createBrowserContext");
  const target = await attach(send, browserContextId);
  const page = {
    ...target,
    context: browserContextId,
    close: () => send("Target.disposeBrowserContext", { browserContextId }),
    closeTab: () => send("Target.closeTarget", { targetId: target.targetId }), // this tab only: the profile and its other tabs stay
    until: untilOn(target, (label) => check(false, `timed out: ${label}`)),
    async click(selector) {
      const box = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (!box) throw new Error(`nothing to press: ${selector}`);
      await pressAt(target, box);
    },
    steady: (selector) => page.until(`new Promise((done) => { const at = () => JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect() ?? null), was = at(); setTimeout(() => done(was !== "null" && at() === was), 250); })`, `${selector} in place`),
    async key(key, code, vk, text) { for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, ...(text && type === "keyDown" ? { text } : {}) }); },
    async shot(name) {
      if (!SHOTS) return;
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, "base64"));
    },
    errors: () => page.eval(`window.__errors`),
  };
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
  if (extra) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: extra });
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  return page;
}

/* ---------- The agent, over /mcp ---------- */
let rpcId = 0;
function agentFor(token) {
  return async (method, params) => {
    const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}), id: ++rpcId }) });
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
}
const toolText = (r) => r?.result?.content?.[0]?.text ?? "";

/* ---------- Made-up scripts ---------- */
const filler = (topic, n) => Array.from({ length: n }, (_, i) => `${topic} note ${i + 1}: a short spoken line that only fills the page so it can scroll.`);
const WALK = { title: "A walk before breakfast", lines: ["What if the best part of your day is over before breakfast?", ...filler("Walk", 14), "Put your shoes by the door the night before. That's the whole trick."] };
const LONG = "Then you cover the bowl with a plate or a clean towel and you simply leave it alone on the kitchen counter for the whole night, which is really all there is to it.";
const SHORT = "Cover the bowl and leave it on the counter overnight. That's all.";
const BREAD = { title: "Bread at home", lines: ["Good bread needs four things: flour, water, salt and time.", ...filler("Bread", 8), LONG, ...filler("Oven", 6)] };
const nameOf = (s) => `${s.title.toLowerCase().replace(/\s+/g, "-")}.md`;

const isOpen = (name) => `document.querySelector("#fileName")?.textContent === ${JSON.stringify(name)} && !document.querySelector("#layout").hidden`;
// Types a made-up script into a new one: the title, then each line as its own paragraph.
async function writeScript(page, s) {
  await page.send("Input.insertText", { text: s.title });
  for (const line of s.lines) {
    await page.key("Enter", "Enter", 13);
    await page.send("Input.insertText", { text: line });
  }
  await page.until(isOpen(nameOf(s)), `${nameOf(s)} is named after its title`, 8000);
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, `${nameOf(s)} is saved`, 8000);
}
async function menuOpen(page) {
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open") && document.querySelector("#scriptList .scripts__open[aria-current]")`, "the script menu with its rows");
  await sleep(150);
}
const row = (name) => `[...document.querySelectorAll("#scriptList .scripts__row")].find((li) => li.querySelector(".scripts__name")?.textContent === ${JSON.stringify(name)})`;
const rowState = (name) => `(() => { const li = ${row(name)}; if (!li) return null; return { spin: !!li.querySelector(".scripts__spin"), note: li.querySelector(".scripts__ai")?.textContent || "", dot: !!li.querySelector(".ai-dot"), current: !!li.querySelector("[aria-current]"), unseen: li.hasAttribute("data-unseen") }; })()`;
async function openFromMenu(page, name) {
  await menuOpen(page);
  await page.eval(`(${row(name)}).querySelector(".scripts__open").click()`);
  await page.until(isOpen(name), `${name} opens from the menu`);
}
const readScript = (page, name) => page.eval(`(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); return await (await (await d.getFileHandle(${JSON.stringify(name)})).getFile()).text(); } catch { return null; } })()`);
// Where the person is in the open script: the window's scroll, the focused line and the caret offset in it.
const where = (page) => page.eval(`(() => { const s = getSelection(), el = document.activeElement; const r = s.rangeCount ? s.getRangeAt(0) : null; return { y: Math.round(scrollY), focus: el?.dataset?.id ? el.textContent.slice(0, 40) : el?.id || el?.tagName, at: r ? r.startOffset : -1, text: document.querySelector("#script").textContent }; })()`);

// A fresh profile with the agent connected.
async function connect(width, height, extra = "") {
  const page = await openTab(width, height, extra);
  const pairing = newPairing();
  const mcp = agentFor(pairing.agentKey);
  await page.send("Page.navigate", { url: `${BASE}/` });
  await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the start screen");
  await page.eval(`localStorage.setItem("script-editor:agent", ${JSON.stringify(JSON.stringify({ key: pairing.tabKey, agent: pairing.agentKey }))}); true`);
  await page.send("Page.reload", {});
  await sleep(300);
  await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the start screen after the token");
  await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1.0" } });
  await page.until(`document.querySelector("#agentBtn").dataset.state === "on"`, "the agent is connected");
  return { page, mcp };
}
// ...and two made-up scripts saved in the browser; B is open.
async function start(width, height, extra = "") {
  const { page, mcp } = await connect(width, height, extra);

  // Two made-up scripts, both saved in the browser.
  await page.steady("#emptyNew");
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "a new script");
  await writeScript(page, WALK);
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuNew").click(); true`);
  await page.until(`document.querySelector("#fileName").textContent !== ${JSON.stringify(nameOf(WALK))}`, "a second new script");
  await writeScript(page, BREAD);
  return { page, mcp, A: nameOf(WALK), B: nameOf(BREAD) };
}
// An ask ("Shorter") on the paragraph that starts with `words` in the open script, taken by the agent.
// `part`: [from, to] of the paragraph's text to ask on (default all of it).
// `take`: false leaves it waiting (the agent does not pick it up).
async function askShorter(page, mcp, words, part = null, take = true) {
  const asksBefore = await page.eval(`document.querySelectorAll("#script .ask").length`);
  await page.eval(`getSelection().removeAllRanges(); document.activeElement?.blur(); true`);
  await page.until(`document.querySelector("#editBar").hidden`, "the edit bar from before has gone");
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith(${JSON.stringify(words)})); el.scrollIntoView({ block: "center" }); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; let n; while ((n = w.nextNode())) if (!n.parentElement.closest("[contenteditable='false']")) nodes.push(n); const total = nodes.reduce((x, y) => x + y.data.length, 0); const part = ${JSON.stringify(part)} || [0, total]; const point = (at) => { for (const x of nodes) { if (at <= x.data.length) return [x, at]; at -= x.data.length; } }; const r = document.createRange(); r.setStart(...point(part[0])); r.setEnd(...point(part[1])); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
  await page.until(`!document.querySelector("#editBar").hidden`, "the edit bar shows on the selection");
  await page.click("#askInput");
  await page.send("Input.insertText", { text: "Shorter" });
  await sleep(80);
  await page.key("Enter", "Enter", 13, "\r");
  await page.until(`document.querySelectorAll("#script .ask").length > ${asksBefore}`, "the ask shows");
  if (!take) return null;
  const asks = JSON.parse(toolText(await mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 5 } })) || "{}").asks || [];
  return asks.find((a) => (part ? true : a.quote?.startsWith(words)));
}
const fileHas = (name, words) => `(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); return (await (await (await d.getFileHandle(${JSON.stringify(name)})).getFile()).text()).includes(${JSON.stringify(words)}); } catch { return false; } })()`;

async function run({ width, height, label, undoBy }) {
  console.log(`--- ${label} (${width} px)`);
  const { page, mcp, A, B } = await start(width, height);

  // In B: an ask on the long sentence ("Shorter").
  const ask = await askShorter(page, mcp, "Then you cover");
  check(!!ask && ask.fileName === undefined, "the agent gets B's ask (the open script's: no file name with it)", JSON.stringify(ask));

  // Back to A, the agent still at work in B: B's menu row shows a spinner and "AI working".
  await openFromMenu(page, A);
  await menuOpen(page);
  const working = await page.eval(rowState(B));
  check(working?.spin && working.note === "AI working" && !working.dot, "B's row: spinner and \"AI working\", no dot", JSON.stringify(working));
  const openRow = await page.eval(rowState(A));
  check(openRow?.current && !openRow.note && !openRow.dot, "the open script's row: no note, no dot", JSON.stringify(openRow));
  await page.shot(`${label}-1-menu-ai-working`);
  await page.key("Escape", "Escape", 27);
  await page.until(`!document.querySelector("#scriptMenu").matches(":popover-open")`, "the menu closes");
  check(await page.eval(`document.querySelector("#aiDot").hidden`), "no dot on the file name while the AI works");

  // Typing in A: scroll a little, put the caret in a line, type.
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Walk note 6")); el.scrollIntoView({ block: "center" }); el.focus(); const t = el.firstChild; getSelection().collapse(t, 12); })()`);
  await page.send("Input.insertText", { text: "really " });
  await sleep(200);
  const before = await where(page);

  // The agent answers B while the person is in A: nothing moves in A.
  const answered = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: SHORT } });
  check(!answered?.result?.isError && /lightly marked|in the text/i.test(toolText(answered)), "answer_ask in B is accepted while A is open", toolText(answered));
  await page.until(`!document.querySelector("#aiDot").hidden`, "the orange dot shows on the file name");
  await sleep(300);
  const after = await where(page);
  check(after.y === before.y && after.focus === before.focus && after.at === before.at && after.text === before.text, "nothing moved in A: same scroll, caret and text", `${JSON.stringify({ ...before, text: before.text.length })} vs ${JSON.stringify({ ...after, text: after.text.length })}`);
  await page.send("Input.insertText", { text: "very " });
  check((await page.eval(`document.activeElement.textContent`)).includes("really very "), "the person keeps typing in A");
  await page.until(fileHas(B, SHORT), "B's file holds the agent's change");
  const bFile = await readScript(page, B);
  check(bFile?.includes(SHORT) && !bFile.includes(LONG), "B's file has the change, not the old sentence");
  check(!(await readScript(page, A))?.includes(SHORT), "A's file never gets B's change");
  const dot = await page.eval(`(() => { const d = document.querySelector("#aiDot").getBoundingClientRect(), n = document.querySelector("#fileName").getBoundingClientRect(), s = getComputedStyle(document.querySelector("#aiDot")); return { w: Math.round(d.width), above: d.top < n.top + n.height / 2 - 2, colour: s.backgroundColor }; })()`);
  check(dot.w >= 9 && dot.above, "the file name's dot is bigger than the 7 px not-saved dot and sits higher, at the corner", JSON.stringify(dot));
  await page.shot(`${label}-2-dot-on-file-name`);
  await menuOpen(page);
  const done = await page.eval(rowState(B));
  check(done?.note === "AI done" && done.dot && !done.spin && done.unseen, "B's row: \"AI done\" and the orange dot, no number", JSON.stringify(done));
  check(!(await page.eval(rowState(A)))?.dot, "the open script never gets a dot");
  await page.shot(`${label}-3-menu-ai-done`);

  // A click opens B at the change, lightly marked, with Undo on the agent's tag; the dot goes.
  await page.eval(`(${row(B)}).querySelector(".scripts__open").click()`);
  await page.until(isOpen(B), "B opens");
  await page.until(`!!document.querySelector("#script .agent-change")`, "the change is lightly marked");
  const view = await page.eval(`(() => { const m = document.querySelector("#script .agent-change").getBoundingClientRect(), top = document.querySelector(".top").getBoundingClientRect().bottom; return { inView: m.top >= top && m.bottom <= innerHeight, text: document.querySelector("#script .agent-change").textContent }; })()`);
  check(view.inView && view.text.includes("Cover the bowl"), "B opens at the change, on screen", JSON.stringify(view));
  await page.until(`!!document.querySelector(".rc__undo")`, "Undo on the agent's tag");
  check(await page.eval(`document.querySelector("#aiDot").hidden`), "the dot goes once the change is seen");
  await page.shot(`${label}-4-at-the-change`);
  if (undoBy === "key") {
    await page.eval(`document.activeElement?.blur(); true`);
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  } else await page.eval(`document.querySelector(".rc__undo").click(); true`);
  await page.until(`document.querySelector("#script").textContent.includes(${JSON.stringify(LONG.slice(0, 60))})`, "Undo puts the old sentence back");
  check(!(await page.eval(`document.querySelector("#script").textContent`)).includes("Cover the bowl and leave") && !(await page.eval(`!!document.querySelector("#script .agent-change")`)), `the agent's words are gone after ${undoBy === "key" ? "Ctrl+Z (one step)" : "Undo on the agent's tag"}`);

  // Back to A: where it was left, caret and all.
  await openFromMenu(page, A);
  await sleep(200);
  const back = await where(page);
  check(Math.abs(back.y - after.y) <= 2 && back.focus.startsWith("Walk note 6:really very ") && back.at === after.at + 5, "A comes back at its scroll place with its caret", `${JSON.stringify({ y: after.y, focus: after.focus, at: after.at })} vs ${JSON.stringify({ y: back.y, focus: back.focus, at: back.at })}`);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// After a reload the change is still in the file and marked; a file another program changed meanwhile opens from the
// file, with the agent's words as "Unsaved changes".
async function runEdges() {
  console.log("--- reload and a file changed elsewhere (1280 px)");
  const { page, mcp, A, B } = await start(1280, 800);
  const first = await askShorter(page, mcp, "Then you cover");
  await openFromMenu(page, A);
  const r1 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: first?.id, kind: "replace", text: SHORT } });
  check(!r1?.result?.isError, "the answer lands in B", toolText(r1));
  await page.until(fileHas(B, SHORT), "B's file holds the change");
  await page.send("Page.reload", {});
  await sleep(300);
  await page.until(`document.readyState === "complete" && !document.querySelector("#emptyReopen").hidden`, "the start screen after a reload");
  await page.steady("#emptyReopen");
  await page.click("#emptyReopen");
  await page.until(`!document.querySelector("#layout").hidden`, "a script opens after the reload");
  if (!(await page.eval(isOpen(B)))) await openFromMenu(page, B);
  // Accepted limit (lead, 2026-11-19): after a reload a background script's marks and asks are gone; its file keeps
  // the agent's change.
  await page.until(`document.querySelector("#script").textContent.includes(${JSON.stringify(SHORT)})`, "after a reload B still has the agent's change");
  const second = await askShorter(page, mcp, "Good bread needs");
  check(!!second, "the agent gets a second ask in B");
  await openFromMenu(page, A);
  // Another program writes B's file before the answer comes: the answer is never written over it.
  await page.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); const w = await (await d.getFileHandle(${JSON.stringify(B)})).createWritable(); await w.write(${JSON.stringify("# Bread at home\n\nSomeone else wrote this.\n")}); await w.close(); return true; })()`);
  const r2 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: second?.id, kind: "replace", text: "Bread needs four things." } });
  check(!r2?.result?.isError, "the second answer is taken while B's file was changed elsewhere", toolText(r2));
  await sleep(500);
  check(!(await page.eval(fileHas(B, "Bread needs four things."))), "B's file changed elsewhere is not written over");
  await openFromMenu(page, B);
  await page.until(`!document.querySelector("#banner").hidden && document.querySelector("#banner").textContent.startsWith("Unsaved changes from")`, "B opens from its file, the agent's words as Unsaved changes");
  check((await page.eval(`document.querySelector("#script").textContent`)).includes("Someone else wrote this."), "B shows what its file holds now");
  await page.eval(`[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "Restore").click(); true`);
  await page.until(`document.querySelector("#script").textContent.includes("Bread needs four things.")`, "Restore brings the agent's words back");
  // Deleting a script the agent just worked in: its dot, its row, its file and its draft all go, and none comes back.
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "B is saved after Restore", 8000);
  const third = await askShorter(page, mcp, "Bread note 3");
  await openFromMenu(page, A);
  const r3 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: third?.id, kind: "replace", text: "Bread note three." } });
  check(!r3?.result?.isError, "a third answer lands in B", toolText(r3));
  await page.until(`!document.querySelector("#aiDot").hidden`, "the dot for B");
  await menuOpen(page);
  await page.eval(`(${row(B)}).querySelector(".scripts__remove").click(); true`);
  await page.until(`!!(${row(B)})?.querySelector(".scripts__delete")`, "Delete asks once more");
  await page.eval(`(${row(B)}).querySelector(".scripts__delete").click(); true`);
  await page.until(`!(${row(B)})`, "B's row is gone", 8000);
  await sleep(600);
  check(await page.eval(`document.querySelector("#aiDot").hidden`), "the dot goes with the deleted script");
  check((await draftOf(page, B)) === null, "no draft comes back under the deleted script's name");
  check((await readScript(page, B)) === null, "the deleted script's file is gone");
  const r4 = await mcp("tools/call", { name: "wait_for_asks", arguments: { waitSeconds: 0 } });
  check(!toolText(r4).includes(B), "the agent gets no ask of the deleted script", toolText(r4));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// A "/" command being typed when the person switches through the file-name menu (lead, 2026-11-19, TOOLS-358): it
// never reaches the script's file, not when it is left and not when the agent's answer lands, and Ctrl+Z can't bring
// it back. Back in the text without switching, it is ordinary text again and saves as usual.
const lineText = (start) => `[...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith(${JSON.stringify(start)}))?.textContent ?? null`;
async function typeCommand(page, line, command) {
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith(${JSON.stringify(line)})); el.scrollIntoView({ block: "center" }); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  for (const ch of command) { await page.send("Input.insertText", { text: ch }); await sleep(40); }
  await page.until(`!document.querySelector("#slashMenu").hidden`, `the parts menu opens on ${command.trim()}`);
}
const fileLacks = async (page, name, words) => { const t = await readScript(page, name); return typeof t === "string" && !t.includes(words); };
async function runSlash(width, height) {
  console.log(`--- a half-typed / command when switching (${width} px)`);
  const { page, mcp, A, B } = await start(width, height);
  const ask = await askShorter(page, mcp, "Then you cover");
  // Back in the text without switching: the command is ordinary text again, and it saves.
  await typeCommand(page, "Bread note 2", " /hoo");
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await page.key("Escape", "Escape", 27);
  await page.until(`!document.querySelector("#scriptMenu").matches(":popover-open")`, "the menu closes");
  // Back in the text with a real click on a line.
  const spot = await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Bread note 3")); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...spot, button: "left", clickCount: 1 });
  await page.until(fileHas(B, " /hoo"), "back in the text, the typed words save as usual", 6000);
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "and the not-saved dot goes", 6000);
  // An answer lands while the menu is open and puts the caret back in the text; Escape, and typing on: it saves again.
  const ask3 = await askShorter(page, mcp, "Bread note 6");
  await typeCommand(page, "Bread note 6", " /sil");
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  const r3 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask3?.id, kind: "replace", text: "Bread note six." } });
  check(!r3?.result?.isError, "an answer lands while the menu is open", toolText(r3));
  await page.key("Escape", "Escape", 27);
  await page.until(`!document.querySelector("#scriptMenu").matches(":popover-open")`, "the menu closes");
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Bread note six")); if (!el.contains(document.activeElement) && document.activeElement !== el) { el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); } })()`);
  await page.send("Input.insertText", { text: "x" });
  await page.until(fileHas(B, " /silx"), "after Escape and typing on, the words save as usual", 6000);

  // Focus going to another button while the menu stays open (Tab): it is ordinary text again and saves.
  await typeCommand(page, "Bread note 7", " /div");
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await page.eval(`document.querySelector("#exportBtn").focus(); true`);
  await page.until(fileHas(B, " /div"), "focus on another button: the words save as usual", 6000);
  await page.key("Escape", "Escape", 27);

  // Switching through the menu while a command is typed; meanwhile the agent shortens the words before it.
  // Two asks in the line the command goes into: its first words (answered while the menu is open) and the rest
  // (answered while A opens: the answer puts the caret back in that line).
  const ask2 = await askShorter(page, mcp, "Bread note 4", [0, 12]);
  const ask4 = await askShorter(page, mcp, "Bread note 4", [14, 33]); // "a short spoken line"
  await typeCommand(page, "Bread note 4", " /on");
  await page.click("#docSwitch"); // a real click: focus goes to the menu (its search box on a desktop, the button on a phone)
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open") && document.querySelector("#scriptList .scripts__open[aria-current]")`, "the script menu");
  const r2 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask2?.id, kind: "replace", text: "Bread note four" } });
  check(!r2?.result?.isError, "an answer lands before the command while the menu is open", toolText(r2));
  const before = "Bread note four: a short line that only fills the page so it can scroll."; // both answers in, no command
  await sleep(2000); // longer than the auto-save pause
  check(await fileLacks(page, B, " /on"), "with the file-name menu open, /on is not saved into B's file");
  // A opens slowly; meanwhile the agent answers in B, which puts the caret back in B's text.
  await page.eval(`(() => { const get = FileSystemFileHandle.prototype.getFile; window.__slowOpen = true; FileSystemFileHandle.prototype.getFile = async function (...a) { if (window.__slowOpen && this.name === ${JSON.stringify(A)}) { window.__slowOpen = false; await new Promise((r) => setTimeout(r, 1500)); } return get.apply(this, a); }; })()`);
  await page.eval(`(${row(A)}).querySelector(".scripts__open").click()`);
  await sleep(300);
  const r4 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask4?.id, kind: "replace", text: "a short line" } });
  check(!r4?.result?.isError, "an answer lands in B while A is still opening", toolText(r4));
  await page.until(isOpen(A), "A opens");
  await sleep(500);
  check(await fileLacks(page, B, " /on"), "leaving B through the menu does not save /on into B's file");
  const r = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: SHORT } });
  check(!r?.result?.isError, "the answer lands in B", toolText(r));
  await page.until(fileHas(B, SHORT), "B's file holds the change");
  check(await fileLacks(page, B, " /on"), "the agent's answer does not bring /on into B's file");
  check(!(await draftOf(page, B))?.includes(" /on"), "B's draft has no /on");
  await openFromMenu(page, B);
  await page.until(`!!document.querySelector("#script .agent-change")`, "B opens at the change");
  const reopened = await page.eval(lineText("Bread note four"));
  check(reopened === before, "B opens with the line as it was before the command", JSON.stringify(reopened));
  for (let i = 0; i < 3; i++) {
    await page.eval(`document.activeElement?.blur(); true`);
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await sleep(200);
  }
  const text = await page.eval(`document.querySelector("#script").textContent`);
  const line4 = (await page.eval(lineText("Bread note four"))) ?? (await page.eval(lineText("Bread note 4")));
  check(text.includes(LONG.slice(0, 60)) && line4 === before, "Ctrl+Z takes the agent's change out and never brings any part of the command back", JSON.stringify(line4));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// The menu is open when an answer lands (release review on PR #78): the row changes in place, so keyboard focus on it
// stays, and a mouse press that has started on it still opens the script.
async function runFocus() {
  console.log("--- the menu open while an answer lands (1280 px)");
  const { page, mcp, A, B } = await start(1280, 800);
  const first = await askShorter(page, mcp, "Then you cover");
  const second = await askShorter(page, mcp, "Bread note 3");
  await openFromMenu(page, A);
  await menuOpen(page);
  await page.eval(`(() => { const b = (${row(B)}).querySelector(".scripts__open"); b.focus(); window.__row = b; })()`);
  const r1 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: first?.id, kind: "replace", text: SHORT } });
  check(!r1?.result?.isError, "the first answer lands in B", toolText(r1));
  await page.until(fileHas(B, SHORT), "B's file holds the first change");
  await sleep(300);
  check(await page.eval(`document.activeElement === window.__row && window.__row.isConnected`), "keyboard focus stays on B's row while it changes");
  const at = await page.eval(`(() => { const r = (${row(B)}).querySelector(".scripts__open").getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
  const r2 = await mcp("tools/call", { name: "answer_ask", arguments: { askId: second?.id, kind: "replace", text: "Bread note three." } });
  check(!r2?.result?.isError, "the second answer lands in B during the press", toolText(r2));
  await page.until(`(${row(B)})?.querySelector(".scripts__ai")?.textContent === "AI done"`, "B's row says AI done");
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  await page.until(isOpen(B), "the press that started before the change still opens B");
  // The agent opens another script while the menu is open: the menu follows (review on PR #79).
  await menuOpen(page);
  const r3 = await mcp("tools/call", { name: "open_script", arguments: { name: A } });
  check(!r3?.result?.isError, "the agent opens A while the menu is open", toolText(r3));
  await page.until(isOpen(A), "A is open");
  await sleep(400);
  const marks = await page.eval(`({ a: !!(${row(A)})?.querySelector("[aria-current]"), b: !!(${row(B)})?.querySelector("[aria-current]") })`);
  check(marks.a && !marks.b, "the menu marks A as the open script, not B", JSON.stringify(marks));
  await page.eval(`(${row(B)}).querySelector(".scripts__open").click()`);
  await page.until(isOpen(B), "a click on B's row opens B again");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Two different scripts called script.md, as Save to video folder names them (release review on PR #78): an answer
// landing in the closed one never touches the open one's draft (its safety net and its Check flags), and Restore
// gives each script its own words.
const writeDisk = (page, path, text) => page.eval(`(async () => { const [dir, name] = ${JSON.stringify(path)}.split("/"); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true }); const w = await (await (await disk.getDirectoryHandle(dir, { create: true })).getFileHandle(name, { create: true })).createWritable(); await w.write(${JSON.stringify(text)}); await w.close(); return true; })()`);
const readDisk = (page, path) => page.eval(`(async () => { try { const [dir, name] = ${JSON.stringify(path)}.split("/"); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); return await (await (await (await disk.getDirectoryHandle(dir)).getFileHandle(name)).getFile()).text(); } catch { return null; } })()`);
// The nth row (from the top, most recent first) with this name that is not the open script.
const otherRow = (name, nth = 0) => `[...document.querySelectorAll("#scriptList .scripts__row")].filter((li) => li.querySelector(".scripts__name")?.textContent === ${JSON.stringify(name)} && !li.querySelector("[aria-current]"))[${nth}]`;
async function openOther(page, name, nth = 0) {
  await menuOpen(page);
  await page.eval(`(${otherRow(name, nth)}).querySelector(".scripts__open").click()`);
}
async function runSameName() {
  console.log("--- two scripts called script.md (1280 px)");
  const { page, mcp } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md(WALK));
  await page.eval(`window.__pick = "a/script.md"; true`);
  await page.steady("#emptyOpen");
  await page.click("#emptyOpen");
  await page.until(`document.querySelector("#script")?.textContent.includes("Good bread needs")`, "the first script.md (bread) opens");
  const ask = await askShorter(page, mcp, "Then you cover");
  check(!!ask, "the agent takes an ask in the bread script.md");
  const shared = await askShorter(page, mcp, "Bread note 3", [14, 33]); // "a short spoken line": words the walk script has too
  await page.eval(`window.__pick = "b/script.md"; true`);
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuOpen").click(); true`);
  await page.until(`document.querySelector("#script")?.textContent.includes("What if the best part")`, "the second script.md (walk) opens");
  // The bread script went to the background: it leaves no copy under the shared name, so the walk script reads none.
  await sleep(500);
  const leftCopy = await draftOf(page, "script.md");
  check(!leftCopy || (!leftCopy.includes("Then you cover") && !leftCopy.includes("Good bread")), "the bread script.md leaves no copy under the shared name as it goes to the background", leftCopy);
  check(!(await page.eval(`!!document.querySelector("#script .ask") || !document.querySelector("#banner").hidden`)), "the walk script.md takes none of the bread script's asks or words");
  const rs = await mcp("tools/call", { name: "answer_ask", arguments: { askId: shared?.id, kind: "replace", text: "a short line" } });
  check(!rs?.result?.isError, "the shared-words ask is answered in the bread script.md, in the background", toolText(rs));
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "the walk script is saved");
  await sleep(600);
  // The walk script's own draft (under its own key, TOOLS-361): a safety net with a B-roll "Check" flag of its own.
  const W = await keyOfDisk(page, "b/script.md");
  const own = JSON.stringify({ text: null, at: 1, asks: [], broll: { B9: true } });
  await page.eval(`localStorage.setItem(${JSON.stringify(`script-editor:draft:${W}`)}, ${JSON.stringify(own)}); true`);
  // Another program changes the bread file, so the answer can't be written there and must wait somewhere.
  await writeDisk(page, "a/script.md", "# Bread at home\n\nSomeone else wrote this.\n");
  const r = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: SHORT } });
  check(!r?.result?.isError, "the answer lands in the closed bread script.md", toolText(r));
  await sleep(1000);
  check((await draftOf(page, W)) === own, "the open walk script.md keeps its own draft and Check flags", await draftOf(page, W));
  check(!(await readDisk(page, "a/script.md"))?.includes(SHORT), "the bread file changed elsewhere is not written over");
  await page.until(`!document.querySelector("#aiDot").hidden`, "the dot for the bread script.md");
  // Leaving the walk script.md with words just typed, for a third script: the draft by that name stays the walk's.
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Walk note 3")); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  await page.send("Input.insertText", { text: " Walk extra." });
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuNew").click(); true`);
  await page.until(`document.querySelector("#fileName").textContent !== "script.md"`, "a third script opens");
  await sleep(1000);
  const walkDraft = await draftOf(page, W);
  check((await readDisk(page, "b/script.md"))?.includes("Walk extra."), "after leaving for a third script, the walk script's words are in its file");
  check(!walkDraft?.includes("Cover the bowl") && !walkDraft?.includes("Good bread"), "and its own draft is still its own", walkDraft);
  await openOther(page, "script.md", 1); // the bread script.md (the walk one is the most recent)
  await page.until(`!document.querySelector("#banner").hidden && document.querySelector("#banner").textContent.startsWith("Unsaved changes from")`, "the bread script.md offers its own words as Unsaved changes");
  await page.eval(`[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "Restore").click(); true`);
  await page.until(`document.querySelector("#script").textContent.includes(${JSON.stringify(SHORT)})`, "Restore brings the agent's words into the bread script.md");
  check(!(await page.eval(`document.querySelector("#script").textContent`)).includes("What if the best part"), "Restore brings no words of the walk script");
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "the bread script.md is saved", 8000);
  await openOther(page, "script.md");
  await page.until(`document.querySelector("#script")?.textContent.includes("What if the best part")`, "the walk script.md opens again");
  await sleep(500);
  const banner = await page.eval(`document.querySelector("#banner").hidden ? "" : document.querySelector("#banner").textContent`);
  check(!banner.startsWith("Unsaved changes") && !(await page.eval(`document.querySelector("#script").textContent`)).includes("Cover the bowl"), "the walk script.md gets none of the bread script's words", banner);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// A background script taken off the list while its save is still on its way (release review on PR #78): when that
// save fails, its words never land under the shared name, in the other script.md's draft.
async function runRemovedMidSave() {
  console.log("--- a background script.md taken off the list mid-save (1280 px)");
  const { page, mcp } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md(WALK));
  await page.eval(`window.__pick = "a/script.md"; true`);
  await page.steady("#emptyOpen");
  await page.click("#emptyOpen");
  await page.until(`document.querySelector("#script")?.textContent.includes("Good bread needs")`, "the bread script.md opens");
  const ask = await askShorter(page, mcp, "Then you cover");
  check(!!ask, "the agent takes an ask in the bread script.md");
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Bread note 2")); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  await page.send("Input.insertText", { text: " Fresh words." }); // not saved yet: the save made as it is left will carry them
  // The next write of a script.md waits, then fails: the bread save made as it goes to the background.
  await page.eval(`(() => { window.__gate = new Promise((r) => { window.__release = r; }); window.__holdNext = true; const create = FileSystemFileHandle.prototype.createWritable; FileSystemFileHandle.prototype.createWritable = async function (...a) { if (window.__holdNext && this.name === "script.md") { window.__holdNext = false; window.__held = true; await window.__gate; throw new DOMException("The file could not be written.", "NotAllowedError"); } return create.apply(this, a); }; })()`);
  await page.eval(`window.__pick = "b/script.md"; true`);
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuOpen").click(); true`);
  await page.until(`document.querySelector("#script")?.textContent.includes("What if the best part")`, "the walk script.md opens");
  await page.until(`window.__held === true`, "the bread save is on its way");
  // Every write under the shared name from now on is recorded.
  await page.eval(`(() => { window.__writes = []; const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === "script-editor:draft:script.md") window.__writes.push(String(v)); return set.call(this, k, v); }; })()`);
  await menuOpen(page);
  await page.eval(`(${otherRow("script.md")}).querySelector(".scripts__remove").click(); true`);
  await sleep(300);
  await page.eval(`window.__release(); true`);
  await sleep(1200);
  const writes = await page.eval(`window.__writes`);
  check(!writes.some((v) => v.includes("Fresh words") || v.includes("Good bread")), "the removed bread script's failed save writes none of its words under the shared name", writes.join(" | ").slice(0, 300));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Found in the sweep before the release (lead, 2026-11-19): deleting a browser script.md while a file on the computer
// called script.md is open never removes that open script's draft (keys go by name).
async function runDeleteSameName() {
  console.log("--- deleting a browser script.md while a file script.md is open (1280 px)");
  const { page } = await connect(1280, 800);
  await page.steady("#emptyNew");
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "a new script");
  await page.send("Input.insertText", { text: "Script" });
  await page.until(`document.querySelector("#fileName").textContent === "script.md"`, "the browser script is called script.md", 8000);
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "it is saved");
  await writeDisk(page, "b/script.md", `# ${WALK.title}\n\n${WALK.lines.join("\n\n")}\n`);
  await page.eval(`window.__pick = "b/script.md"; true`);
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuOpen").click(); true`);
  await page.until(`document.querySelector("#script")?.textContent.includes("What if the best part")`, "the file script.md opens");
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "it is saved");
  await sleep(600);
  const F = await keyOfDisk(page, "b/script.md");
  const own = JSON.stringify({ text: null, at: 1, asks: [], broll: { B9: true } }); // the open file's own draft
  await page.eval(`localStorage.setItem(${JSON.stringify(`script-editor:draft:${F}`)}, ${JSON.stringify(own)}); true`);
  await menuOpen(page);
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__remove").click(); true`);
  await page.until(`!!(${browserScriptRow})?.querySelector(".scripts__delete")`, "Delete asks once more");
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__delete").click(); true`);
  await page.until(`!(${browserScriptRow})`, "the browser script.md is gone from the list", 8000);
  await sleep(500);
  check((await draftOf(page, F)) === own, "the open file script.md keeps its own draft", await draftOf(page, F));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Opening an "AI done" script from its menu row while the Storyboard is shown (release review on PR #78): it switches
// to the Script view and opens at the change.
async function runBoard() {
  console.log("--- AI done, opened from the Storyboard (1280 px)");
  const { page, mcp, A, B } = await start(1280, 800);
  const ask = await askShorter(page, mcp, "Then you cover");
  await page.eval(`window.scrollTo(0, 0); true`);
  await openFromMenu(page, A);
  const r = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: SHORT } });
  check(!r?.result?.isError, "the answer lands in B", toolText(r));
  await page.until(`!document.querySelector("#aiDot").hidden`, "the dot for B");
  await page.click(`#viewSwitch [data-view="board"]`);
  await page.until(`document.querySelector("#layout").dataset.view === "board"`, "the Storyboard shows");
  await openFromMenu(page, B);
  await page.until(`document.querySelector("#layout").dataset.view === ""`, "opening B from its row shows the Script view", 4000);
  await page.until(`(() => { const m = document.querySelector("#script .agent-change"); if (!m) return false; const r = m.getBoundingClientRect(), top = document.querySelector(".top").getBoundingClientRect().bottom; return r.top >= top && r.bottom <= innerHeight; })()`, "B opens at the change, on screen", 4000);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Release review on PR #78 (P0): deleting a browser script.md while another script.md is kept aside (a third script
// open) never clears that name's data: its draft, its B-roll link and its saved B-roll list.
const idbGet = (page, key) => page.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onupgradeneeded = () => r.result.createObjectStore("handles"); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get(${JSON.stringify(key)}); q.onsuccess = () => res(JSON.stringify(q.result ?? null)); q.onerror = () => res("error"); }; r.onerror = () => res("error"); })`);
const idbPut = (page, key, value) => page.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onupgradeneeded = () => r.result.createObjectStore("handles"); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); t.objectStore("handles").put(${JSON.stringify(value)}, ${JSON.stringify(key)}); t.oncomplete = () => res(true); t.onerror = () => res(false); }; r.onerror = () => res(false); })`);
async function runDeleteKeptSameName() {
  console.log("--- deleting a browser script.md while a file script.md is kept aside (1280 px)");
  const { page, mcp } = await connect(1280, 800);
  await page.steady("#emptyNew");
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "a new script");
  await page.send("Input.insertText", { text: "Script" });
  await page.until(`document.querySelector("#fileName").textContent === "script.md"`, "the browser script is called script.md", 8000);
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "it is saved");
  await writeDisk(page, "b/script.md", `# ${WALK.title}\n\n${WALK.lines.join("\n\n")}\n`);
  await page.eval(`window.__pick = "b/script.md"; true`);
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuOpen").click(); true`);
  await page.until(`document.querySelector("#script")?.textContent.includes("What if the best part")`, "the file script.md opens");
  const ask = await askShorter(page, mcp, "Walk note 3");
  check(!!ask, "the agent takes an ask in the file script.md");
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuNew").click(); true`); // a third script: the file script.md goes to the background
  await page.until(`document.querySelector("#fileName").textContent !== "script.md"`, "a third script opens");
  await sleep(800);
  // The file script.md's own data (under its own key, TOOLS-361): a draft, a B-roll link and a saved B-roll list.
  const F = await keyOfDisk(page, "b/script.md");
  const draft = JSON.stringify({ text: null, at: 1, asks: [], broll: { B9: true } });
  await page.eval(`localStorage.setItem(${JSON.stringify(`script-editor:draft:${F}`)}, ${JSON.stringify(draft)}); localStorage.setItem(${JSON.stringify(`script-editor:brollList:${F}`)}, ${JSON.stringify(JSON.stringify("kept list"))}); true`);
  await idbPut(page, `broll:${F}`, { name: "b-roll.md" });
  await idbPut(page, `brollList:${F}`, "the B-roll list");
  await menuOpen(page);
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__remove").click(); true`);
  await page.until(`!!(${browserScriptRow})?.querySelector(".scripts__delete")`, "Delete asks once more");
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__delete").click(); true`);
  await page.until(`!(${browserScriptRow})`, "the browser script.md is gone from the list", 8000);
  await sleep(800);
  check((await page.eval(`localStorage.getItem(${JSON.stringify(`script-editor:draft:${F}`)})`)) === draft, "the kept file script.md keeps its draft");
  check((await page.eval(`localStorage.getItem(${JSON.stringify(`script-editor:brollList:${F}`)})`)) === JSON.stringify("kept list"), "the kept file script.md keeps its saved B-roll list (local)");
  check((await idbGet(page, `broll:${F}`)) === JSON.stringify({ name: "b-roll.md" }), "the kept file script.md keeps its B-roll link", await idbGet(page, `broll:${F}`));
  check((await idbGet(page, `brollList:${F}`)) === JSON.stringify("the B-roll list"), "the kept file script.md keeps its saved B-roll list", await idbGet(page, `brollList:${F}`));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

/* ---------- TOOLS-361: each script's own key, not its file name ---------- */
// The key a file on the "disk" goes by: its id in IndexedDB `fileIds`, found with isSameEntry.
const keyOfDisk = (page, path) => page.eval(`(async () => { const [dir, name] = ${JSON.stringify(path)}.split("/"); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle(dir)).getFileHandle(name); const list = await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get("fileIds"); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); }; r.onerror = () => res([]); }); for (const e of list) if (await e.handle.isSameEntry(h)) return "file:" + e.id; return null; })()`);
// The newest draft kept for a script: each tab keeps its own (drafts.js), and older versions kept one for all tabs.
const draftOf = (page, key) => page.eval(`((key) => Object.entries(localStorage).filter(([k]) => k === "script-editor:draft:" + key || k.startsWith("script-editor:tabDraft:") && k.split(":").slice(3).join(":") === key).map(([, v]) => v).sort((a, b) => JSON.parse(b).at - JSON.parse(a).at)[0] ?? null)(${JSON.stringify(key)})`);
const shotLabels = (page) => page.eval(`[...document.querySelectorAll("#script .shot-frame__jump")].map((b) => b.getAttribute("aria-label"))`);
// The row of the script.md saved in the browser in the script menu (a file on disk has no tag).
const browserScriptRow = `[...document.querySelectorAll("#scriptList .scripts__row")].find((li) => li.querySelector(".scripts__name")?.textContent === "script.md" && li.querySelector(".scripts__tag"))`;
const md = (s) => `# ${s.title}\n\n${s.lines.join("\n\n")}\n`;
const listFor = (rows) => `# B-roll\n\n| # | What to show | Over (A-roll line) | How to make it |\n| --- | --- | --- | --- |\n${rows.map(([id, what, over]) => `| ${id} | ${what} | "${over}" | Photo |`).join("\n")}\n`;
const BREAD_LIST = listFor([["B1", "Flour and a clock", BREAD.lines[0]], ["B2", "A bowl under a towel", "Then you cover…"]]);
const PART = [LONG.indexOf("the bowl"), LONG.indexOf(", which")], OVERNIGHT = "the bowl and leave it overnight"; // B2's line keeps its first words
const WALK_LIST = listFor([["B1", "Shoes by the door", WALK.lines.at(-1)]]);
async function pickOpen(page, path, words) {
  await page.eval(`window.__pick = ${JSON.stringify(path)}; true`);
  if (await page.eval(`!document.querySelector("#layout").hidden`)) {
    await menuOpen(page);
    await page.eval(`document.querySelector("#menuOpen").click(); true`);
  } else {
    await page.steady("#emptyOpen");
    await page.click("#emptyOpen");
  }
  await page.until(`document.querySelector("#script")?.textContent.includes(${JSON.stringify(words)})`, `${path} opens`);
}
// Two files called script.md: each keeps its own draft, B-roll list and "Check" flags, also for the agent's change
// made while it was in the background and after a reload; what was kept under the name before opens in the first.
async function runOwnKeys() {
  console.log("--- two files called script.md keep their own drafts, B-roll and Check flags (1280 px)");
  const { page, mcp } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md(WALK));
  // Kept under the name before TOOLS-361: a B-roll list linked without a file and a draft with a "Check" flag.
  await idbPut(page, "broll:script.md", { name: "bread-broll.md", text: BREAD_LIST });
  await page.eval(`localStorage.setItem("script-editor:draft:script.md", ${JSON.stringify(JSON.stringify({ text: null, at: 1, asks: [], broll: { B1: true } }))}); true`);
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the bread script.md shows the B-roll list kept under its name");
  check((await shotLabels(page)).some((l) => l.includes("B1: Flour and a clock · Check")), "old data still opens: the list and its Check flag", JSON.stringify(await shotLabels(page)));
  const A = await keyOfDisk(page, "a/script.md");
  check(/^file:/.test(A || ""), "the bread script.md has a key of its own", A);
  check((await page.eval(`localStorage.getItem("script-editor:draft:script.md")`)) === null && (await idbGet(page, "broll:script.md")) === "null", "the name lets go of what it held");
  // An ask over B2's line, answered while the walk script.md is open; another ask stays waiting.
  const ask = await askShorter(page, mcp, "Then you cover", PART);
  await askShorter(page, mcp, "Bread note 3", [14, 33], false);
  check(!!ask, "the agent takes an ask in the bread script.md; another waits");
  await pickOpen(page, "b/script.md", "What if the best part");
  const B = await keyOfDisk(page, "b/script.md");
  check(!!B && B !== A, "the walk script.md has another key", `${A} ${B}`);
  await sleep(600);
  check((await shotLabels(page)).length === 0 && (await page.eval(`!document.querySelector("#script .ask") && document.querySelector("#banner").hidden`)), "the walk script.md shows none of the bread script's list, asks or words");
  await idbPut(page, `broll:${B}`, { name: "walk-broll.md", text: WALK_LIST }); // a list of its own, read when it opens next
  const r = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: OVERNIGHT } });
  check(!r?.result?.isError, "the answer lands in the bread script.md, in the background", toolText(r));
  for (let i = 0; i < 100 && !(await readDisk(page, "a/script.md"))?.includes(OVERNIGHT); i++) await sleep(60);
  check((await readDisk(page, "a/script.md"))?.includes(OVERNIGHT), "the bread file holds the change");
  check(!(await readDisk(page, "b/script.md"))?.includes(OVERNIGHT), "the walk file does not");
  await sleep(600);
  const aDraft = await draftOf(page, A), bDraft = await draftOf(page, B);
  check(!!aDraft && aDraft.includes(OVERNIGHT) && aDraft.includes('"B2":true') && aDraft.includes('"status":"waiting"'), "the background script keeps its own draft: the marked change, its open ask and the new Check flag", aDraft?.slice(0, 300));
  check(!bDraft || (!bDraft.includes(OVERNIGHT) && !bDraft.includes("B2")), "the walk script.md's draft holds nothing of the bread script", bDraft?.slice(0, 300));
  // A reload: the bread script.md is no longer in memory; its marks, asks and flags come back from its own draft.
  await nextPage(page, "the start screen after the reload");
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(`!!document.querySelector("#script .agent-change")`, "after the reload, the agent's change is still marked");
  check((await page.eval(`document.querySelector("#script .agent-change").textContent`)).includes("leave it overnight"), "the mark is on the agent's words");
  await page.until(`!!document.querySelector("#script .ask")`, "the open ask is back");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the bread list shows");
  const labels = await shotLabels(page);
  check(labels.some((l) => l.includes("B1:") && l.includes("· Check")) && labels.some((l) => l.includes("B2:") && l.includes("· Check")), "both Check flags are back: the old one and the background answer's", JSON.stringify(labels));
  await page.eval(`document.querySelector("#script .agent-change").scrollIntoView({ block: "center" }); true`);
  await page.until(`!!document.querySelector(".rc__undo")`, "Undo on the agent's tag after the reload");
  await page.shot("ownkeys-1-bread-after-reload");
  await page.eval(`document.querySelector(".rc__undo").click(); true`);
  await page.until(`document.querySelector("#script").textContent.includes("the bowl with a plate")`, "Undo after the reload puts the person's words back");
  await pickOpen(page, "b/script.md", "What if the best part");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 1`, "the walk script.md shows its own list");
  const walk = await shotLabels(page);
  check(walk.length === 1 && walk[0].includes("Shoes by the door") && !walk[0].includes("Check"), "the walk script.md: its own shot, no Check", JSON.stringify(walk));
  check(await page.eval(`!document.querySelector("#script .agent-change") && !document.querySelector("#script .ask") && document.querySelector("#banner").hidden`), "the walk script.md: no marks, asks or Unsaved changes of the bread script");
  await page.shot("ownkeys-2-walk-own-list");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// A reload while the agent still holds an ask in a background script: the ask comes back from the draft the script
// wrote as it was left, and the agent's answer still lands (review round 2 on TOOLS-361).
async function runReloadHeld() {
  console.log("--- a reload while the agent holds an ask in a background script (1280 px)");
  const { page, mcp } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md(WALK));
  await pickOpen(page, "a/script.md", "Good bread needs");
  const ask = await askShorter(page, mcp, "Then you cover", PART);
  check(!!ask, "the agent takes an ask in the bread script.md");
  await pickOpen(page, "b/script.md", "What if the best part");
  await sleep(600);
  await nextPage(page, "the start screen after the reload");
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(`!!document.querySelector("#script .ask")`, "the ask the agent holds is back in the bread script.md");
  const r = await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: OVERNIGHT } });
  check(!r?.result?.isError, "the agent's answer to it still lands", toolText(r));
  await page.until(`document.querySelector("#script").textContent.includes(${JSON.stringify(OVERNIGHT)})`, "the answer is in the bread script.md");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// Moving to keys with a full storage (second look round 2 on TOOLS-361): one B-roll list copy fails, so the name keeps
// its list, link and draft and the move is not marked done; a file opened on that page takes nothing alone (SL-1); the
// next page tries again and both files get them.
const FULL_ONCE = `(() => { if (localStorage.getItem("smoke:fullOnce") !== "1") return; const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { if (typeof k === "string" && k.startsWith("brollList:file:") && localStorage.getItem("smoke:fullOnce") === "1") { localStorage.removeItem("smoke:fullOnce"); throw new DOMException("The storage is full.", "QuotaExceededError"); } return put.call(this, v, k); }; })();`;
async function runMigrateFull() {
  console.log("--- moving to keys with a full storage, then again (1280 px)");
  const { page } = await connect(1280, 800, FULL_ONCE);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md({ ...BREAD, title: "Bread in folder b" })); // two files of that name (SL-1)
  await sleep(50);
  await page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle("a")).getFileHandle("script.md"), hb = await (await disk.getDirectoryHandle("b")).getFileHandle("script.md"); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put([{ handle: hb, name: "script.md", at: Date.now() }, { handle: h, name: "script.md", at: Date.now() - 1000 }], "recent"); s.delete("fileIds"); s.delete("fileIdsSince"); s.put({ name: "bread-broll.md", draft: true }, "broll:script.md"); s.put(${JSON.stringify(BREAD_LIST)}, "brollList:script.md"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(UNSAVED)}, at: Date.now() + 60000, asks: [] })); localStorage.setItem("smoke:fullOnce", "1"); return true; })()`);
  await page.send("Page.reload", {});
  await sleep(300);
  await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyOpen") && localStorage.getItem("smoke:fullOnce") === null`, "the update meets a full storage once");
  await sleep(800);
  check((await page.eval(`localStorage.getItem("script-editor:draft:script.md")`))?.includes("Words typed before the update"), "the name keeps its draft");
  check((await idbGet(page, "brollList:script.md")) === JSON.stringify(BREAD_LIST) && (await idbGet(page, "broll:script.md")) !== "null", "the name keeps its list and link");
  check((await idbGet(page, "fileIdsSince")) === "null", "the move is not marked done");
  // The same page, storage working again: the older file opens by its name and takes nothing alone (SL-1).
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the older file shows the list its name has");
  await sleep(500);
  check((await idbGet(page, "brollList:script.md")) === JSON.stringify(BREAD_LIST) && (await idbGet(page, "broll:script.md")) !== "null", "opening one file on the same page takes nothing alone: the name keeps its list and link");
  await nextPage(page, "the next page");
  await page.until(`localStorage.getItem("script-editor:draft:script.md") === null`, "the next page hands the draft over", 6000);
  // Opened last, the a file is the newest on the list now: it takes the draft; b gets the list too.
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(offersUnsaved, "the file opened last offers the words typed before the update");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the file opened last shows the list");
  await pickOpen(page, "b/script.md", "Bread in folder b");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the other file shows the list too");
  check(await page.eval(`document.querySelector("#banner").hidden || !document.querySelector("#banner").textContent.startsWith("Unsaved changes")`), "the other file does not get the unsaved words");
  check((await idbGet(page, "broll:script.md")) === "null" && (await idbGet(page, "brollList:script.md")) === "null", "the name lets go once everything is kept");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// Seeds two files called script.md on the recent list, a list and link kept under the name, and no move done yet.
const seedTwoOnList = (page) => page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = async (d) => (await disk.getDirectoryHandle(d)).getFileHandle("script.md"); const recent = [{ handle: await h("b"), name: "script.md", at: Date.now() }, { handle: await h("a"), name: "script.md", at: Date.now() - 1000 }]; await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put(recent, "recent"); s.delete("fileIds"); s.delete("fileIdsSince"); s.put({ name: "bread-broll.md", draft: true }, "broll:script.md"); s.put(${JSON.stringify(BREAD_LIST)}, "brollList:script.md"); t.oncomplete = res; }; }); return true; })()`);
// SL-3 (lead's fix round): while smoke:recentFails is set, every read of the recent list fails.
const RECENT_FAILS = `(() => { if (localStorage.getItem("smoke:recentFails") !== "1") return; const get = IDBObjectStore.prototype.get; IDBObjectStore.prototype.get = function (k) { if (k === "recent") throw new DOMException("The recent list can't be read.", "UnknownError"); return get.call(this, k); }; })();`;
async function runMigrateList() {
  console.log("--- moving to keys when the recent list can't be read (1280 px)");
  const { page } = await connect(1280, 800, RECENT_FAILS);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md({ ...BREAD, title: "Bread in folder b" }));
  await seedTwoOnList(page);
  await page.eval(`localStorage.setItem("smoke:recentFails", "1"); true`);
  await nextPage(page, "a page whose recent list can't be read");
  await sleep(1200);
  check((await idbGet(page, "fileIdsSince")) === "null", "a recent list that can't be read never marks the move done");
  check((await idbGet(page, "broll:script.md")) !== "null" && (await idbGet(page, "brollList:script.md")) === JSON.stringify(BREAD_LIST), "the name keeps its list and link");
  await page.eval(`localStorage.removeItem("smoke:recentFails"); true`);
  await nextPage(page, "the next page");
  await page.until(idbHas("fileIdsSince"), "the next page marks the move done", 6000);
  await pickOpen(page, "b/script.md", "Bread in folder b");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the newest file shows the list");
  await pickOpen(page, "a/script.md", "Bread at home");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "the older file shows the list too");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// SL-2 (lead's fix round): a browser copy already moved to a file, still held open by a tab, is not a script in the
// browser: the move gives the name's draft to the file on the list.
const HOLD_COPY = `(() => { if (localStorage.getItem("smoke:holdCopy") === "1") navigator.locks.request("script-editor:script:script.md", { mode: "shared" }, () => new Promise(() => {})); })();`;
async function runMovedCopy() {
  console.log("--- a moved browser copy held by a tab does not keep the name's draft (1280 px)");
  const { page } = await connect(1280, 800, HOLD_COPY);
  await writeDisk(page, "a/script.md", md(BREAD));
  await page.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts", { create: true }); const w = await (await d.getFileHandle("script.md", { create: true })).createWritable(); await w.write("# Moved\\n\\nA copy left behind.\\n"); await w.close(); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle("a")).getFileHandle("script.md"); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put([{ handle: h, name: "script.md", at: Date.now() }], "recent"); s.delete("fileIds"); s.delete("fileIdsSince"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:movedCopies", JSON.stringify(["script.md"])); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(UNSAVED)}, at: Date.now() + 60000, asks: [] })); localStorage.setItem("smoke:holdCopy", "1"); return true; })()`);
  await nextPage(page, "the page, the moved copy held");
  await page.until(`localStorage.getItem("script-editor:draft:script.md") === null`, "the name's draft is handed to the file", 6000);
  check((await page.eval(`localStorage.getItem("script-editor:movedCopies")`))?.includes("script.md"), "the copy is still a moved copy (held by a tab)");
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(offersUnsaved, "the file offers the words typed before the update");
  await page.eval(`localStorage.removeItem("smoke:holdCopy"); true`);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// Fable's round (2026-11-19) on the second look's P0: every read in the hand-over fails loudly. While `flag` is set in
// local storage, reading `key` there fails; __getItem still reads it for the check.
const LOCAL_FAILS = (flag, key) => `(() => { const get = Storage.prototype.getItem; window.__getItem = (k) => get.call(localStorage, k); if (get.call(localStorage, ${JSON.stringify(flag)}) !== "1") return; Storage.prototype.getItem = function (k) { if (k === ${JSON.stringify(key)}) throw new DOMException("Local storage can't be read.", "SecurityError"); return get.call(this, k); }; })();`;
const idbHas = (key) => `(async () => { const r = await new Promise((res) => { const o = indexedDB.open("script-editor", 1); o.onsuccess = () => { const q = o.result.transaction("handles").objectStore("handles").get(${JSON.stringify(key)}); q.onsuccess = () => res(q.result); }; }); return !!r; })()`;
const UNSAVED = `${md(BREAD).trimEnd()}\n\nWords typed before the update.\n`;
const offersUnsaved = `!document.querySelector("#banner").hidden && document.querySelector("#banner").textContent.startsWith("Unsaved changes")`;
// One file script.md on the recent list, a draft kept under its name, no move done yet; `flags` are set for the next page.
const seedOneWithDraft = (page, flags) => page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle("a")).getFileHandle("script.md"); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put([{ handle: h, name: "script.md", at: Date.now() }], "recent"); s.delete("fileIds"); s.delete("fileIdsSince"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(UNSAVED)}, at: Date.now() + 60000, asks: [] })); for (const f of ${JSON.stringify(flags)}) localStorage.setItem(f, "1"); return true; })()`);
async function nextPage(page, label) {
  await page.send("Page.reload", {});
  await sleep(300);
  await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyOpen")`, label);
}
// The P0: a draft that can't be read at the move is never taken for "no draft" (it was counted as handed over, and
// deleted): the name keeps it, the move is not marked done, and the next page hands it to the file.
async function runMigrateDraft() {
  console.log("--- moving to keys when the name's draft can't be read (1280 px)");
  const { page } = await connect(1280, 800, LOCAL_FAILS("smoke:draftFails", "script-editor:draft:script.md"));
  await writeDisk(page, "a/script.md", md(BREAD));
  await seedOneWithDraft(page, ["smoke:draftFails"]);
  await nextPage(page, "a page whose draft can't be read");
  await sleep(1200);
  check((await page.eval(`window.__getItem("script-editor:draft:script.md")`))?.includes("Words typed before the update"), "the name keeps its draft: a read that failed is never \"no draft\"");
  check((await idbGet(page, "fileIdsSince")) === "null", "the move is not marked done");
  check((await keyOfDisk(page, "a/script.md")) === null, "the file has no id yet: it goes by its name, where its draft is");
  await page.eval(`localStorage.removeItem("smoke:draftFails"); true`);
  await nextPage(page, "the next page");
  await page.until(`localStorage.getItem("script-editor:draft:script.md") === null`, "the next page hands the draft over", 6000);
  await page.until(idbHas("fileIdsSince"), "and marks the move done", 6000);
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(offersUnsaved, "the file offers the words typed before the update");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// The same for the names of the copies left behind (browserHas): a list that can't be read is never "no copy left
// behind". Here a moved copy is still in the browser's folder; taken for a browser script, it would keep the name's
// draft for good and the move would be marked done.
async function runCopiesUnread() {
  console.log("--- moving to keys when the list of copies left behind can't be read (1280 px)");
  const { page } = await connect(1280, 800, HOLD_COPY + LOCAL_FAILS("smoke:copiesFail", "script-editor:movedCopies"));
  await writeDisk(page, "a/script.md", md(BREAD));
  await page.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts", { create: true }); const w = await (await d.getFileHandle("script.md", { create: true })).createWritable(); await w.write("# Moved\\n\\nA copy left behind.\\n"); await w.close(); localStorage.setItem("script-editor:movedCopies", JSON.stringify(["script.md"])); return true; })()`);
  await seedOneWithDraft(page, ["smoke:holdCopy", "smoke:copiesFail"]);
  await nextPage(page, "a page whose list of left copies can't be read");
  await sleep(1200);
  check((await page.eval(`window.__getItem("script-editor:draft:script.md")`))?.includes("Words typed before the update"), "the name keeps its draft");
  check((await idbGet(page, "fileIdsSince")) === "null", "the move is not marked done");
  await page.eval(`localStorage.removeItem("smoke:copiesFail"); true`);
  await nextPage(page, "the next page");
  await page.until(`localStorage.getItem("script-editor:draft:script.md") === null`, "the next page hands the draft to the file", 6000);
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(offersUnsaved, "the file offers the words typed before the update");
  await page.eval(`localStorage.removeItem("smoke:holdCopy"); true`);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// The P1: a key a tab remembers never goes stale. Save as onto a file that has a key keeps that key (it got a new
// one, and a script of that file open or kept aside went on writing under the old one); a key that fell off the id
// list is put back when the tab is looked at again, so the next page still finds what was written under it.
const SAVE_PICK = `window.showSaveFilePicker = async () => { const [dir, name] = window.__savePick.split("/"); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true }); return (await disk.getDirectoryHandle(dir, { create: true })).getFileHandle(name, { create: true }); };`;
const keysOfDisk = (page, path) => page.eval(`(async () => { const [dir, name] = ${JSON.stringify(path)}.split("/"); const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle(dir)).getFileHandle(name); const list = await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get("fileIds"); q.onsuccess = () => res(q.result || []); }; }); const out = []; for (const e of list) if (await e.handle.isSameEntry(h)) out.push("file:" + e.id); return out; })()`);
async function runSameKey() {
  console.log("--- one file, one key: Save as onto a file that has a key, and a key that fell off the list (1280 px)");
  const { page } = await connect(1280, 800, SAVE_PICK);
  await writeDisk(page, "b/script.md", md(WALK));
  await pickOpen(page, "b/script.md", "What if the best part");
  const B = await keyOfDisk(page, "b/script.md");
  check(/^file:/.test(B || ""), "the file has a key of its own", B);
  // A new script in the browser, then Export → Markdown file (.md) onto b/script.md, through the picker's own handle.
  await menuOpen(page);
  await page.eval(`document.querySelector("#menuNew").click(); true`);
  await page.until(`document.querySelector("#fileName").textContent !== "script.md"`, "a new script");
  await writeScript(page, { title: "Tea at four", lines: ["Boil the water first."] });
  await page.eval(`window.__savePick = "b/script.md"; true`);
  await page.click("#exportBtn");
  await page.until(`document.querySelector("#exportMenu").matches(":popover-open")`, "the Export menu");
  await page.click(`[data-export="markdown"]`);
  for (let i = 0; i < 100 && !(await readDisk(page, "b/script.md"))?.includes("Boil the water first"); i++) await sleep(60);
  check((await readDisk(page, "b/script.md"))?.includes("Boil the water first"), "the picked file holds the script");
  await page.until(isOpen("script.md"), "the script is the file now");
  await sleep(400);
  const after = await keysOfDisk(page, "b/script.md");
  check(after.length === 1 && after[0] === B, "Save as onto a file that has a key keeps that key, one entry", `${B} ${JSON.stringify(after)}`);
  // 200 other files push it off the list (here: its entry is taken out); the tab is looked at again.
  await page.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); t.objectStore("handles").put([], "fileIds"); t.oncomplete = () => res(true); }; })`);
  check((await keysOfDisk(page, "b/script.md")).length === 0, "the key fell off the list");
  await page.eval(`window.dispatchEvent(new Event("focus")); true`);
  for (let i = 0; i < 60 && (await keysOfDisk(page, "b/script.md")).length === 0; i++) await sleep(60);
  check(JSON.stringify(await keysOfDisk(page, "b/script.md")) === JSON.stringify([B]), "looked at again, the tab puts the key back", JSON.stringify(await keysOfDisk(page, "b/script.md")));
  await nextPage(page, "the next page");
  await pickOpen(page, "b/script.md", "Boil the water first");
  check((await keyOfDisk(page, "b/script.md")) === B, "the next page finds the file under the same key");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// The round of 2026-11-20, the second look's P1: a file one tab has in use is never pushed off the id list by the files
// another tab opens. Each tab holds a Web Lock per id; the tab that writes the list asks which are held.
const heldFor = (key) => `navigator.locks.query().then((q) => q.held.some((l) => l.name === "script-editor:file-in-use:" + ${JSON.stringify(key)}.slice("file:".length) && l.mode === "shared"))`;
async function runTwoTabs() {
  console.log("--- two tabs: a file open in one is never pushed off the id list by the other (1280 px)");
  const { page } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await pickOpen(page, "a/script.md", "Good bread needs");
  const A = await keyOfDisk(page, "a/script.md");
  check(/^file:/.test(A || ""), "the file open in the first tab has a key of its own", A);
  check(await page.eval(heldFor(A || "")), "the first tab holds a lock for its id");
  // A second tab of the same browser. 199 other files were opened since (here: put on the list in front of it), so
  // the list is full with the first tab's file at its end; then the second tab opens one more.
  const other = await openTab(1280, 800, "", page.context);
  await other.send("Page.navigate", { url: `${BASE}/` });
  await other.until(`document.readyState === "complete" && !!document.querySelector("#emptyOpen")`, "the second tab");
  check(await other.eval(heldFor(A || "")), "the second tab sees that lock");
  await other.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const fill = await disk.getDirectoryHandle("fill", { create: true }); const added = []; for (let i = 0; i < 199; i++) added.push({ handle: await fill.getFileHandle("f" + i + ".md", { create: true }), id: "fill" + i }); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"), s = t.objectStore("handles"), q = s.get("fileIds"); q.onsuccess = () => s.put([...added, ...q.result], "fileIds"); t.oncomplete = res; }; }); return true; })()`);
  const ids = async () => JSON.parse(await other.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get("fileIds"); q.onsuccess = () => res(JSON.stringify((q.result || []).map((e) => e.id))); }; })`));
  const before = await ids();
  check(before.length === 200 && `file:${before.at(-1)}` === A, "the list is full, the first tab's file at its end", `${before.length} ${before.at(-1)}`);
  await writeDisk(other, "b/other.md", md(WALK));
  await pickOpen(other, "b/other.md", "What if the best part");
  for (let i = 0; i < 60 && !(await keyOfDisk(other, "b/other.md")); i++) await sleep(60);
  const B = await keyOfDisk(other, "b/other.md"), after = await ids();
  check(/^file:/.test(B || "") && `file:${after[0]}` === B, "the second tab's file has its key, at the front", `${B} ${after[0]}`);
  check(after.length === 200, "the list stays within its size", after.length);
  check((await keyOfDisk(other, "a/script.md")) === A, "the file open in the first tab is still on the list", JSON.stringify(after.slice(0, 3)));
  check(`file:${after[1]}` === A, "a file in use counts as opened most recently: right behind the one just opened", after[1]);
  check(!after.includes("fill198"), "the list let go of the file not opened for longest instead");
  // The first tab reloads: its next page finds what it kept under that key.
  await nextPage(page, "the first tab's next page");
  await pickOpen(page, "a/script.md", "Good bread needs");
  check((await keyOfDisk(page, "a/script.md")) === A, "the first tab's next page finds the file under the same key");
  // The first tab closes: its lock goes with it, so the list may let go of the file again one day.
  await page.closeTab();
  for (let i = 0; i < 60 && (await other.eval(heldFor(A || ""))); i++) await sleep(60);
  check(!(await other.eval(heldFor(A || ""))), "the first tab closed: its lock is gone");
  const errs = await other.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await other.close();
}
// The round of 2026-11-20, the second look's P0: while the move waits for its list and link copies, another tab keeps
// words under the file's key (played here inside the write of the first copy). They are never written over: the
// hand-over stops, the name keeps everything and the move is not marked done; the next page decides again, and the
// file offers the words written later.
const TYPED = `${md(BREAD).trimEnd()}\n\nTyped in the other tab meanwhile.\n`;
const OTHER_TAB_ONCE = `(() => { if (localStorage.getItem("smoke:otherTab") !== "1") return; const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { if (typeof k === "string" && k.startsWith("brollList:file:") && localStorage.getItem("smoke:otherTab") === "1") { localStorage.removeItem("smoke:otherTab"); localStorage.setItem("script-editor:draft:" + k.slice("brollList:".length), JSON.stringify({ text: ${JSON.stringify(TYPED)}, at: Date.now() + 120000, asks: [] })); } return put.call(this, v, k); }; })();`;
async function runHandRace() {
  console.log("--- moving to keys while another tab keeps words under the file's key (1280 px)");
  const { page } = await connect(1280, 800, OTHER_TAB_ONCE);
  await writeDisk(page, "a/script.md", md(BREAD));
  // A move that could not finish before: the file has its id, and its name still has a draft, a list and a link.
  await page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle("a")).getFileHandle("script.md"); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put([{ handle: h, name: "script.md", at: Date.now() }], "recent"); s.put([{ handle: h, id: "had1" }], "fileIds"); s.delete("fileIdsSince"); s.put({ name: "bread-broll.md", draft: true }, "broll:script.md"); s.put(${JSON.stringify(BREAD_LIST)}, "brollList:script.md"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(UNSAVED)}, at: Date.now() + 60000, asks: [] })); localStorage.setItem("smoke:otherTab", "1"); return true; })()`);
  await nextPage(page, "a page whose move meets words from another tab");
  await page.until(`localStorage.getItem("smoke:otherTab") === null`, "the other tab wrote while the copies were made", 6000);
  await sleep(1200);
  check((await draftOf(page, "file:had1"))?.includes("Typed in the other tab meanwhile"), "the words the other tab kept under the file's key are not written over");
  check((await draftOf(page, "script.md"))?.includes("Words typed before the update"), "the name keeps its draft");
  check((await idbGet(page, "broll:script.md")) !== "null" && (await idbGet(page, "brollList:script.md")) === JSON.stringify(BREAD_LIST), "and its list and link");
  check((await idbGet(page, "fileIdsSince")) === "null", "the move is not marked done");
  await nextPage(page, "the next page");
  await page.until(idbHas("fileIdsSince"), "the next page finishes the move", 6000);
  check((await draftOf(page, "file:had1"))?.includes("Typed in the other tab meanwhile"), "the words written later stay under the file's key");
  check((await draftOf(page, "script.md")) === null, "the name's older draft goes");
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(offersUnsaved, "the file offers the words the other tab kept");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 2`, "and shows the list its name had");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// The same P0 where the tabs can tell each other: a draft is never written under the key of a file another tab has in
// use (that tab may keep words there at any moment). The first tab has the file open while the second tab's page
// tries the move again: it stops; once the first tab has gone, the next page hands the words over.
async function runHandInUse() {
  console.log("--- moving to keys while another tab has the file open (1280 px)");
  const { page } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await pickOpen(page, "a/script.md", "Good bread needs");
  const A = await keyOfDisk(page, "a/script.md");
  check(/^file:/.test(A || ""), "the file open in the first tab has a key of its own", A);
  // A move that could not finish before: the file has its id, and its name still has a draft, a list and a link.
  await page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = await (await disk.getDirectoryHandle("a")).getFileHandle("script.md"); await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put([{ handle: h, name: "script.md", at: Date.now() }], "recent"); s.delete("fileIdsSince"); s.put({ name: "bread-broll.md", draft: true }, "broll:script.md"); s.put(${JSON.stringify(BREAD_LIST)}, "brollList:script.md"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(UNSAVED)}, at: Date.now() + 60000, asks: [] })); return true; })()`);
  const other = await openTab(1280, 800, "", page.context);
  await other.send("Page.navigate", { url: `${BASE}/` });
  await other.until(`document.readyState === "complete" && !!document.querySelector("#emptyOpen")`, "the second tab");
  await sleep(1200);
  check((await draftOf(other, A)) === null, "no draft is written under the key of a file the first tab has in use");
  check((await draftOf(other, "script.md"))?.includes("Words typed before the update"), "the name keeps its draft");
  check((await idbGet(other, "broll:script.md")) !== "null" && (await idbGet(other, "brollList:script.md")) === JSON.stringify(BREAD_LIST), "and its list and link");
  check((await idbGet(other, "fileIdsSince")) === "null", "the move is not marked done");
  await page.closeTab();
  for (let i = 0; i < 60 && (await other.eval(heldFor(A || ""))); i++) await sleep(60);
  await nextPage(other, "the second tab's next page, the first tab gone");
  await other.until(idbHas("fileIdsSince"), "the next page finishes the move", 6000);
  check((await draftOf(other, A))?.includes("Words typed before the update"), "the file has the words its name kept");
  check((await draftOf(other, "script.md")) === null, "and the name let go of them");
  await pickOpen(other, "a/script.md", "Good bread needs");
  await other.until(offersUnsaved, "the file offers the words typed before the update");
  check((await keyOfDisk(other, "a/script.md")) === A, "under the same key");
  const errs = await other.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await other.close();
}
// A browser script.md's own keys go by its name: a file script.md seen for the first time takes none of them, and once
// the browser script is deleted (a file script.md on the list) they go, so the next new file script.md starts clean
// (review round 1 on TOOLS-361).
async function runDeleteThenNew() {
  console.log("--- a browser script.md's keys stay its own, and go with it (1280 px)");
  const { page } = await connect(1280, 800);
  await page.steady("#emptyNew");
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "a new script");
  await page.send("Input.insertText", { text: "Script" });
  await page.until(`document.querySelector("#fileName").textContent === "script.md"`, "the browser script is called script.md", 8000);
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "it is saved");
  // The browser script's own B-roll list and an unsaved draft, under its name.
  await idbPut(page, "broll:script.md", { name: "browser-broll.md", text: WALK_LIST });
  await page.eval(`localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: "# Script\\n\\nBrowser words.\\n", at: Date.now() + 60000, asks: [] })); true`);
  await writeDisk(page, "b/script.md", md(WALK));
  await writeDisk(page, "c/script.md", md(WALK));
  await pickOpen(page, "b/script.md", "What if the best part");
  await sleep(800);
  check((await shotLabels(page)).length === 0 && (await page.eval(`document.querySelector("#banner").hidden`)), "a file script.md seen for the first time takes none of the browser script's list or words", JSON.stringify(await shotLabels(page)));
  check((await idbGet(page, "broll:script.md")) !== "null", "the browser script keeps its list");
  await menuOpen(page);
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__remove").click(); true`);
  await page.until(`!!(${browserScriptRow})?.querySelector(".scripts__delete")`, "Delete asks once more");
  await page.eval(`(${browserScriptRow}).querySelector(".scripts__delete").click(); true`);
  await page.until(`!(${browserScriptRow})`, "the browser script.md is gone from the list", 8000);
  await sleep(500);
  check((await idbGet(page, "broll:script.md")) === "null" && (await page.eval(`localStorage.getItem("script-editor:draft:script.md")`)) === null, "its keys go with it, though a file script.md is on the list");
  await page.key("Escape", "Escape", 27);
  await pickOpen(page, "c/script.md", "What if the best part");
  await sleep(800);
  check((await shotLabels(page)).length === 0 && (await page.eval(`document.querySelector("#banner").hidden`)), "the next new file script.md starts clean: no list, no Unsaved changes", JSON.stringify(await shotLabels(page)));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}
// The files on the recent list when this version first runs take what was kept under their name: each gets the B-roll
// list, the newest the draft ("Unsaved changes"), and the name lets go.
async function runMigrate() {
  console.log("--- moving to keys: the files on the list take what their name held (1280 px)");
  const { page } = await connect(1280, 800);
  await writeDisk(page, "a/script.md", md(BREAD));
  await writeDisk(page, "b/script.md", md(WALK));
  await sleep(50);
  const unsaved = `${md(WALK).trimEnd()}\n\nWords typed before the update.\n`;
  await page.eval(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); const h = async (d) => (await disk.getDirectoryHandle(d)).getFileHandle("script.md"); const recent = [{ handle: await h("b"), name: "script.md", at: Date.now() }, { handle: await h("a"), name: "script.md", at: Date.now() - 1000 }]; await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const t = r.result.transaction("handles", "readwrite"); const s = t.objectStore("handles"); s.put(recent, "recent"); s.delete("fileIds"); s.delete("fileIdsSince"); s.put({ name: "shared-broll.md", text: ${JSON.stringify(listFor([["B1", "Flour and a clock", BREAD.lines[0]], ["B2", "Shoes by the door", WALK.lines.at(-1)]]))} }, "broll:script.md"); t.oncomplete = res; }; }); localStorage.setItem("script-editor:draft:script.md", JSON.stringify({ text: ${JSON.stringify(unsaved)}, at: Date.now() + 5000, asks: [] })); return true; })()`);
  await nextPage(page, "the start screen after the update");
  await page.until(`localStorage.getItem("script-editor:draft:script.md") === null`, "the name's draft is handed to a file", 6000);
  await pickOpen(page, "b/script.md", "What if the best part");
  await page.until(offersUnsaved, "the newest script.md offers the words typed before the update");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 1`, "the newest script.md shows the list its name had");
  await pickOpen(page, "a/script.md", "Good bread needs");
  await page.until(`document.querySelectorAll("#script .shot-frame__jump").length === 1`, "the older script.md shows the list its name had too");
  check(await page.eval(`document.querySelector("#banner").hidden || !document.querySelector("#banner").textContent.startsWith("Unsaved changes")`), "the older script.md does not get the newest one's unsaved words");
  check((await idbGet(page, "broll:script.md")) === "null", "the name lets go of the list link");
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Release review on PR #78 (P2): a script left while the Storyboard shows keeps its caret; it comes back in the Script view.
async function runBoardCaret() {
  console.log("--- the caret of a script left from the Storyboard (1280 px)");
  const { page, A, B } = await start(1280, 800);
  await openFromMenu(page, A);
  await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].find((x) => x.textContent.startsWith("Walk note 6")); el.scrollIntoView({ block: "center" }); el.focus(); getSelection().collapse(el.firstChild, 12); })()`);
  await sleep(200);
  await page.click(`#viewSwitch [data-view="board"]`);
  await page.until(`document.querySelector("#layout").dataset.view === "board"`, "the Storyboard shows");
  await openFromMenu(page, B); // A is left while the Storyboard shows
  await openFromMenu(page, A);
  await page.click(`#viewSwitch [data-view="script"]`);
  await page.until(`document.querySelector("#layout").dataset.view === ""`, "the Script view shows");
  await sleep(300);
  const at = await page.eval(`(() => { const s = getSelection(), el = document.activeElement; return { line: el?.textContent?.slice(0, 11), at: s.rangeCount ? s.getRangeAt(0).startOffset : -1 }; })()`);
  check(at.line === "Walk note 6" && at.at === 12, "A's caret comes back where it was", JSON.stringify(at));
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Release review on PR #78 (SL-1): a "/" command is being typed, "Open a script…" is chosen and the picker is cancelled.
// Nothing opened, so focus elsewhere makes the command ordinary text again, and it saves as usual.
async function runOpenCancelled() {
  console.log("--- a / command, then Open a script… cancelled (1280 px)");
  const { page, B } = await start(1280, 800);
  await typeCommand(page, "Bread note 4", " /on");
  await page.eval(`window.__pick = null; true`); // the picker is cancelled
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await page.eval(`document.querySelector("#menuOpen").click(); true`);
  await sleep(500);
  check(await page.eval(`document.querySelector("#fileName").textContent === ${JSON.stringify(B)}`), "B is still open");
  await page.eval(`document.querySelector("#exportBtn").focus(); true`); // focus moves to another button
  await page.until(fileHas(B, " /on"), "after the cancelled picker, the typed words save as usual", 6000);
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();

  // Where the browser has no file picker (Firefox, Safari), "Open a script…" uses a file field and returns at once.
  console.log("--- the same where the browser has no file picker (1280 px)");
  const fb = await start(1280, 800, "delete window.showOpenFilePicker;");
  await fb.page.send("Page.setInterceptFileChooserDialog", { enabled: true }); // the chooser is answered below
  const fileInput = async () => (await fb.page.send("DOM.querySelector", { nodeId: (await fb.page.send("DOM.getDocument", {})).root.nodeId, selector: "#fileInput" })).nodeId;
  // (a) A file is picked: focus moves while the dialog is open, and the "/" command still stays out of B.
  await typeCommand(fb.page, "Bread note 4", " /on");
  await fb.page.click("#docSwitch");
  await fb.page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await fb.page.eval(`document.querySelector("#menuOpen").click(); true`);
  await sleep(300);
  await fb.page.eval(`document.querySelector("#exportBtn").focus(); true`); // focus comes back elsewhere after the dialog
  const pickDir = new URL("../.scratch/tools-358/", import.meta.url).pathname;
  mkdirSync(pickDir, { recursive: true }); // a fresh checkout has no .scratch folder
  const pickPath = `${pickDir}picked.md`;
  writeFileSync(pickPath, "# Picked\n\nA picked script.\n");
  await fb.page.send("DOM.setFileInputFiles", { files: [pickPath], nodeId: await fileInput() });
  await fb.page.until(`document.querySelector("#fileName").textContent === "picked.md"`, "the picked script opens");
  await sleep(800);
  check(await fileLacks(fb.page, fb.B, " /on"), "with no file picker, picking a file still leaves the / command out of B");
  // (b) The file field is cancelled: back in B, the typed words save as usual.
  await openFromMenu(fb.page, fb.B);
  await typeCommand(fb.page, "Bread note 5", " /sil");
  await fb.page.click("#docSwitch");
  await fb.page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await fb.page.eval(`document.querySelector("#menuOpen").click(); true`);
  await sleep(300);
  await fb.page.eval(`document.querySelector("#fileInput").dispatchEvent(new Event("cancel")); document.querySelector("#exportBtn").focus(); true`);
  await fb.page.until(fileHas(fb.B, " /sil"), "with no file picker, after a cancel the typed words save as usual", 6000);
  const fbErrs = await fb.page.errors();
  check(!fbErrs.length, "no page error or CSP violation (no file picker)", fbErrs.join(" | "));
  await fb.page.close();
}

// A browser script left while the agent works in it can't be deleted from another tab; when its file goes anyway, the
// agent's answer is offered from memory, with a copy (TOOLS-656).
async function runAsideTwoTabs() {
  console.log("--- a script kept aside, and another tab that deletes it (1280 px)");
  const { page, mcp, A, B } = await start(1280, 800);
  const ask = await askShorter(page, mcp, "Then you cover");
  await openFromMenu(page, A);
  // The second tab stays without an agent: the first one keeps it.
  await page.eval(`localStorage.removeItem("script-editor:agent"); true`);
  const other = await openTab(1280, 800, "", page.context);
  await other.send("Page.navigate", { url: `${BASE}/` });
  await other.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the second tab");
  await other.steady("#emptyNew");
  await other.click("#emptyNew");
  await other.until(`!document.querySelector("#layout").hidden`, "a new script in the second tab");
  await menuOpen(other);
  const x = `(${row(B)}).querySelector(".scripts__remove, .scripts__delete")`;
  await other.eval(`${x}.focus(); ${x}.click(); ${x}.click(); true`);
  check(await other.until(`${x}.textContent === "In use elsewhere"`, "the button's answer"), "delete is refused while the agent works in the script in the first tab");
  check((await readScript(page, B)) !== null, "the script is still there");
  await other.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); await d.removeEntry(${JSON.stringify(B)}); return true; })()`);
  await page.send("Page.bringToFront");
  await mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: SHORT } });
  const line = `document.querySelector("#banner").textContent`;
  check(await page.until(`${line}.startsWith(${JSON.stringify(`${B} is gone: it was renamed or deleted elsewhere`)})`, "the line that says so"), "the line says its file is gone", await page.eval(line));
  await page.eval(`[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "Open it").click(); true`);
  await page.until(isOpen(B), "it opens from memory");
  check((await page.eval(`document.querySelector("#script").textContent`)).includes(SHORT), "with the agent's words");
  await page.eval(`[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "Save a copy").click(); true`);
  await page.until(`document.querySelector("#banner").hidden && document.querySelector("#saveState").dataset.state === ""`, "the copy is saved");
  const name = await page.eval(`document.querySelector("#fileName").textContent`);
  check((await readScript(page, name))?.includes(SHORT), "Save a copy puts them in a file", name);
  for (const p of [page, other]) { const errs = await p.errors(); check(!errs.length, "no page error or CSP violation", errs.join(" | ")); }
  await other.closeTab();
  await page.close();
}

// Studio videos (TOOLS-657), with a stand-in for the Studio helper whose files are kept in local storage: a video picked
// again opens the one copy that was kept aside, and an agent's edit in a video the person left goes into its prompter file.
const STUDIO = String.raw`(() => {
  const KEY = "smoke:studio", real = window.fetch;
  window.fetch = async (url, o = {}) => {
    const at = /^http:\/\/127\.0\.0\.1:47830(.*)$/.exec(String(url))?.[1];
    if (at === undefined) return real(url, o);
    const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { "Content-Type": "application/json" } });
    const [, id, role] = /^\/api\/videos\/([^/]+)\/role\/([^?]+)/.exec(at) || [];
    if (!id) return json({}, 404);
    const all = JSON.parse(localStorage.getItem(KEY)) ?? { "v:script": "# Video\n\nSome words that can be shorter.\n\nMore words that can be shorter.\n", "x:script": "# Next\n\nOther words.\n" }, key = id + ":" + role;
    if (o.method !== "PUT") return key in all ? json({ text: all[key], version: "v" + all[key].length }) : json({}, 404);
    if (role === localStorage.getItem("smoke:locked")) return json({}, 500);
    all[key] = o.body;
    localStorage.setItem(KEY, JSON.stringify(all));
    return json({ version: "v" + o.body.length });
  };
})();`;
async function runStudioReturn() {
  console.log("--- a Studio video left while the agent works in it (1280 px)");
  const { page, mcp } = await connect(1280, 800, STUDIO);
  const pick = async (id, words) => {
    await sleep(2100); // a video picked while someone types asks first
    await page.eval(`document.dispatchEvent(new CustomEvent("techies:videoselect", { detail: { id: "${id}", video: { id: "${id}", title: "${id === "v" ? "Video" : "Next"}" } } })); true`);
    await page.until(`!document.querySelector("#layout").hidden && document.querySelector("#script").textContent.includes(${JSON.stringify(words)})`, `video ${id} opens`);
  };
  const file = (key) => page.eval(`JSON.parse(localStorage.getItem("smoke:studio") || "{}")[${JSON.stringify(key)}] ?? ""`);
  const text = () => page.eval(`document.querySelector("#script").textContent`);
  const answer = (ask, words) => mcp("tools/call", { name: "answer_ask", arguments: { askId: ask?.id, kind: "replace", text: words } });
  const line = `(document.querySelector("#banner").hidden ? "" : document.querySelector("#banner").textContent)`;
  await pick("v", "Some words");
  const first = await askShorter(page, mcp, "Some words");
  await pick("x", "Other words");
  await answer(first, "Few words.");
  await page.until(`(JSON.parse(localStorage.getItem("smoke:studio") || "{}")["v:script"] || "").includes("Few words.")`, "the answer reaches the script's file");
  await sleep(300);
  check((await file("v:prompter")).includes("Few words.") && !(await file("v:prompter")).includes("Some words"), "the prompter file of the video left has the agent's words", await file("v:prompter"));
  check(await page.eval(`!document.querySelector("#aiDot").hidden`), "the dot says the agent is done elsewhere");
  await pick("v", "Few words.");
  check(await page.eval(`document.querySelector("#aiDot").hidden`), "picked again: no old copy of it is left behind");
  check(await page.eval(line) === "", "picked again: nothing is asked", await page.eval(line));
  const asks = JSON.parse(toolText(await mcp("tools/call", { name: "list_asks", arguments: {} })) || "{}").asks || [];
  check(asks.filter((a) => a.id === first?.id).length === 1, "picked again: its ask is there once", JSON.stringify(asks));
  // The prompter file can't be written: the script is saved, and the person sees which file is not.
  const second = await askShorter(page, mcp, "More words");
  await pick("x", "Other words");
  await page.eval(`localStorage.setItem("smoke:locked", "prompter"); true`);
  await answer(second, "Shorter too.");
  check(await page.until(`${line}.startsWith("Not saved: the prompter file of Video")`, "the line about the prompter file"), "a prompter file that can't be written is said", await page.eval(line));
  await page.shot("studio-prompter-line");
  await page.eval(`[...document.querySelectorAll("#banner button")].find((b) => b.textContent === "Open it")?.click(); true`);
  await page.until(`document.querySelector("#script").textContent.includes("Shorter too.")`, "Open it opens the video");
  check((await file("v:script")).includes("Shorter too.") && !(await file("v:prompter")).includes("Shorter too."), "the script is saved, its prompter file is not");
  check(await page.eval(`document.querySelector("#saveState").textContent`) === "Not saved", "the open video says Not saved");
  await page.shot("studio-prompter-not-saved");
  await page.eval(`localStorage.removeItem("smoke:locked"); true`);
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
  await page.until(`document.querySelector("#saveState").textContent === ""`, "Ctrl+S clears it");
  check((await file("v:prompter")).includes("Shorter too."), "Ctrl+S writes the prompter file after all", await file("v:prompter"));
  check((await text()).includes("Few words.") && (await text()).includes("Shorter too."), "both answers are in the script");
  // Missed again, and then the page reloads: Not saved is back with the script, and opening it writes the file.
  await page.eval(`localStorage.setItem("smoke:locked", "prompter"); (() => { const el = [...document.querySelectorAll("#script .block")].at(-1); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  await page.send("Input.insertText", { text: " Typed last." });
  await page.until(`document.querySelector("#saveState").textContent === "Not saved"`, "the prompter file is missed again", 6000);
  for (const locked of [true, false]) {
    if (!locked) await page.eval(`localStorage.removeItem("smoke:locked"); true`);
    await page.send("Page.reload");
    await sleep(800);
    await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the page after the reload");
    await pick("v", "Typed last.");
    if (locked) await sleep(400); else await page.until(`document.querySelector("#saveState").textContent === ""`, "Not saved goes by itself", 5000);
    check(await page.eval(`document.querySelector("#saveState").textContent`) === (locked ? "Not saved" : ""), locked ? "after a reload the video still says Not saved" : "opened once it can be written: Not saved is gone, without typing");
    check((await file("v:prompter")).includes("Typed last.") === !locked, locked ? "its prompter file is still the old one" : "and the prompter file has the last words", await file("v:prompter"));
  }
  const errs = await page.errors();
  check(!errs.length, "no page error or CSP violation", errs.join(" | "));
  await page.close();
}

// Two tabs in a fresh Chrome profile. The writer deliberately ignores the editor's locks.
// Use real browser files. Simulate a matching timestamp or a failed write where needed.
async function runDeleteRecovery(late, { compete = false, fault = "" } = {}) {
  const page = await openTab(1280, 800);
  try {
    const other = await openTab(1280, 800, "", page.context);
    for (const tab of [other, page]) {
      await tab.send("Page.navigate", { url: BASE + "/" });
      await tab.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the opening screen");
    }
    const name = "recovery.md", draft = JSON.stringify({ text: "draft", at: 123, asks: [] });
    const write = (text, replace, tab = other, path = name) => tab.eval(`(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts", { create: true });
      const path = ${JSON.stringify(path)};
      if (${replace}) await dir.removeEntry(path);
      const file = await dir.getFileHandle(path, { create: true });
      const w = await file.createWritable();
      await w.write(${JSON.stringify(text)});
      await w.close();
      return (await file.getFile()).lastModified;
    })()`);
    await page.eval(`document.querySelector("#emptyNew").click(); true`);
    await page.until(`!document.querySelector("#layout").hidden`, "an open script");
    const stamp = await write("first", false);
    await idbPut(page, "brollList:" + name, "shots");
    await page.eval(`localStorage.setItem("script-editor:draft:recovery.md", ${JSON.stringify(draft)}); true`);
    await menuOpen(page);
    const button = `(${row(name)}).querySelector("button[aria-label='Delete recovery.md']")`;
    await page.eval(`${button}.click(); true`);
    await page.until(`${button}.hasAttribute("data-confirm")`, "Delete is armed");
    if (late) {
      await page.eval(`(() => {
        const move = FileSystemFileHandle.prototype.move;
        FileSystemFileHandle.prototype.move = async function (...args) {
          if (this.name === "recovery.md") await new Promise(resolve => { window.resumeMove = resolve; });
          return move.apply(this, args);
        };
        return true;
      })()`);
    } else {
      await page.eval(`(() => {
        const d = Object.getOwnPropertyDescriptor(File.prototype, "lastModified");
        Object.defineProperty(File.prototype, "lastModified", { ...d, get() {
          return this.name === "recovery.md" ? ${stamp} : d.get.call(this);
        } });
        return true;
      })()`);
      await write("first", true);
    }
    await page.eval(`${button}.click(); true`);
    if (late) {
      await page.until("!!window.resumeMove", "paused after the final check");
      await write("other", false);
      await page.eval("window.resumeMove(); true");
    }
    const undo = 'document.querySelector("#scriptList .scripts__recover")';
    await page.until(`${undo}?.textContent.includes("Undo")`, "Undo on the row");
    if (late) {
      await page.closeTab();
      await other.send("Page.bringToFront");
      if (!await other.until('!document.querySelector("#emptyDeleted").hidden', "Deleted scripts visible in the other tab")) return;
      await other.click("#emptyDeleted");
      await other.until('!!document.querySelector("#deletedList button")', "Restore in the other tab");
    }
    const ui = late ? other : page;
    const rival = compete && late ? await openTab(1280, 800, "", page.context) : other;
    if (compete && late) {
      await rival.send("Page.navigate", { url: BASE + "/" });
      await rival.until('document.readyState === "complete" && !!document.querySelector("#emptyNew")', "another writer");
    }
    // Observe actual creation attempts, independently of the name shown by the UI.
    await ui.eval(`(() => {
      window.destinations = [];
      const get = FileSystemDirectoryHandle.prototype.getFileHandle;
      FileSystemDirectoryHandle.prototype.getFileHandle = async function (n, options) {
        if (this.name === "scripts" && options?.create) {
          window.destinations.push(n);
          if (${compete} && window.destinations.length === 1) await new Promise(resolve => { window.reserve = resolve; });
        }
        return get.call(this, n, options);
      };
      return true;
    })()`);
    if (compete) await ui.eval(`(() => {
      const write = FileSystemWritableFileStream.prototype.write;
      FileSystemWritableFileStream.prototype.write = async function (...args) {
        if (args[0] instanceof Uint8Array) await new Promise(resolve => { window.publishCopy = resolve; });
        return write.apply(this, args);
      };
      return true;
    })()`);
    if (fault === "interrupted") await ui.eval(`(() => {
      const prototype = FileSystemWritableFileStream.prototype, close = prototype.close;
      prototype.close = async function () {
        await close.call(this);
        window.copyClosed = true;
        await new Promise(() => {});
      };
      return true;
    })()`);
    else if (fault) await ui.eval(`(() => {
      const prototype = FileSystemWritableFileStream.prototype, write = prototype.write;
      prototype.write = async function (bytes) {
        if (!(bytes instanceof Uint8Array)) return write.call(this, bytes);
        prototype.write = write;
        if (${JSON.stringify(fault)} === "quota") throw new DOMException("Full", "QuotaExceededError");
        const wrong = bytes.slice();
        wrong[0] ^= 1;
        return write.call(this, wrong);
      };
      return true;
    })()`);
    const action = late ? 'document.querySelector("#deletedList button")' : undo;
    await ui.eval(`${action}.click(); true`);
    const pattern = /^recovery-restored-[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}\.md$/;
    let intercepted;
    if (fault === "interrupted") {
      if (!await page.until("!!window.copyClosed", "bytes published before readback")) return;
      const partial = await page.eval("window.destinations[0]");
      await page.closeTab();
      check(pattern.test(partial) && await readScript(other, partial) === "first", "interrupted copy survived closing its tab");
      await other.send("Page.bringToFront");
      if (!await other.until('!document.querySelector("#emptyDeleted").hidden', "Deleted scripts visible in the other tab")) return;
      await other.click("#emptyDeleted");
      if (!await other.until('!!document.querySelector("#deletedList button")', "recovery after interruption")) return;
      await other.eval('document.querySelector("#deletedList button").click(); true');
      if (!await other.until('document.querySelector("#deletedList .scripts__action")?.textContent === "Restored"', "retry in other tab")) return;
      const [copy] = JSON.parse(await idbGet(other, "recent"));
      check(pattern.test(copy.name) && copy.name !== partial, "retry after interruption picked another path");
      check(await readScript(other, copy.name) === "first" && await readScript(other, partial) === "first", "both copies survived");
      check(await draftOf(other, copy.name) === draft, "draft recovered after interruption");
      check(await idbGet(other, "brollList:" + copy.name) === JSON.stringify("shots"), "B-roll recovered after interruption");
      return;
    }
    if (fault) {
      if (!await ui.until(`${action}?.textContent.includes("Try again")`, "failed copy still offers recovery")) return;
      const original = await ui.eval(`(async () => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("deleted-scripts");
        for await (const h of folder.values()) return (await h.getFile()).text();
      })()`);
      check(original === (late ? "other" : "first"), "holding still contains the original after " + fault);
      const failed = await ui.eval("window.destinations[0]");
      check(pattern.test(failed), "even the failed attempt used a fresh name");
      check(await idbGet(ui, "brollList:" + failed) === "null" && await draftOf(ui, failed) === null,
        "no metadata on an unverified copy");
      await ui.eval(`${action}.click(); true`);
    }
    if (compete) {
      // Reuse the old name with no metadata. Also beat the editor to the first random path.
      if (!await ui.until("!!window.reserve", "paused before destination creation")) return;
      intercepted = await ui.eval("window.destinations[0]");
      if (!pattern.test(intercepted)) return check(false, "first reservation has a fresh random name");
      await write(late ? "" : "old name reused", false, rival);
      await write("competing words", false, rival, intercepted);
      await idbPut(rival, "brollList:" + intercepted, "competing shots");
      await rival.eval(`localStorage.setItem(${JSON.stringify("script-editor:draft:" + intercepted)}, "competing draft"); true`);
      await ui.eval("window.reserve(); true");
      if (!await ui.until("!!window.publishCopy", "paused right at the write into the new name")) return;
      const writing = await ui.eval("window.destinations.at(-1)");
      check(writing !== intercepted && pattern.test(writing), "the second reservation uses fresh randomness");
      const blocked = await rival.eval(`(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts");
        const file = await dir.getFileHandle(${JSON.stringify(writing)});
        try { const stream = await file.createWritable(); await stream.abort(); return false; }
        catch (error) { return error.name === "NoModificationAllowedError"; }
      })()`);
      check(blocked, "the browser blocks an outside writer at the last write");
      await ui.eval("window.publishCopy(); true");
    }
    if (!await ui.until(late ? 'document.querySelector("#deletedList .scripts__action")?.textContent === "Restored"'
      : 'document.querySelector("#scriptNotice:not(:empty)")?.textContent.startsWith("Restored ")', "the restore finished")) return;
    const shown = await ui.eval(late ? 'document.querySelector("#deletedList .scripts__name").textContent'
      : 'document.querySelector("#scriptNotice:not(:empty)").textContent.slice("Restored ".length)');
    const paths = await ui.eval("window.destinations");
    const restored = paths.at(-1);
    check(shown === name, "the recovery status keeps the original title", shown);
    check(paths.length === (compete || fault ? 2 : 1) && new Set(paths).size === paths.length &&
      paths.every(path => pattern.test(path)), "each attempt uses a fresh private name");
    const recent = JSON.parse(await idbGet(other, "recent"));
    check(recent[0]?.browser && recent[0].name === restored, "history identifies the verified copy");
    check(await readScript(rival, name) === (compete ? (late ? "" : "old name reused") : null),
      "the original path stays untouched, even when empty");
    check(await idbGet(rival, "brollList:" + name) === "null" && await draftOf(rival, name) === null,
      "the original name received no restored metadata");
    if (compete) {
      check(await readScript(rival, intercepted) === "competing words", "the competing script survived");
      check(await idbGet(rival, "brollList:" + intercepted) === JSON.stringify("competing shots"), "the competing B-roll survived");
      check(await rival.eval(`localStorage.getItem(${JSON.stringify("script-editor:draft:" + intercepted)})`) === "competing draft", "the competing draft survived");
    }
    check(await readScript(other, restored) === (late ? "other" : "first"), "restored all words");
    check(await idbGet(other, "brollList:" + restored) === JSON.stringify("shots"), "restored B-roll");
    check(await draftOf(other, restored) === draft, "restored the draft");
  } finally { await page.close(); }
}

// Compare with a known user filename, never derive the expected title from the restore result.
// Reopen in another tab for Restore. Use the script menu for Undo.
async function runRecoveryTitle(reopen, width, long = false) {
  const page = await openTab(width, 800);
  const title = long ? "木漏れ日と川沿いの朝の散歩".repeat(4) + ".md" : "Morning walk.md";
  const action = reopen ? "Restore" : "Undo";
  const visible = (what, actual, expected) => {
    console.log(action, what, JSON.stringify(actual));
    check(actual === expected, action + " " + what, JSON.stringify(actual));
  };
  const enter = async (tab, selector) => {
    await tab.eval(`document.querySelector(${JSON.stringify(selector)}).focus(); true`);
    await tab.key("Enter", "Enter", 13, "\r");
  };
  const capture = async (tab, label) => {
    await tab.eval('Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1).map(a => a.finished)).then(() => true)');
    await tab.shot(width + "-" + action + (long ? "-retry" : "") + label);
  };
  async function visit(tab) {
    await tab.send("Page.navigate", { url: BASE + "/" });
    await tab.until('document.readyState === "complete" && !!document.querySelector("#emptyNew")', "ready");
  }
  try {
    await visit(page);
    await page.click("#emptyNew");
    await page.until('!document.querySelector("#layout").hidden', "a different open script");
    const words = (reopen ? "# Morning walk\n\n" : "") + "Walk to the river.\n";
    await page.eval(`(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts", { create: true });
      const handle = await dir.getFileHandle(${JSON.stringify(title)}, { create: true });
      const writer = await handle.createWritable();
      await writer.write(${JSON.stringify(words)});
      await writer.close();
    })()`);
    await idbPut(page, "broll:" + title, { name: "Morning walk-broll.md", draft: true });
    await idbPut(page, "brollList:" + title, listFor([["B1", "Riverbank", "Walk to the river."]]));
    await menuOpen(page);
    const remove = '#scriptList [aria-label="Delete ' + title + '"]';
    await enter(page, remove);
    await page.until('!!document.querySelector("#scriptList [data-confirm]")', "keyboard Delete confirmation");
    await page.key("Enter", "Enter", 13, "\r");
    if (!await page.until('!!document.querySelector("#scriptList .scripts__recover")', "Undo after confirmation")) {
      console.log(await page.eval('document.querySelector("#scriptList").innerText'), await page.errors());
      return;
    }
    const ui = reopen ? await openTab(width, 800, "", page.context) : page;
    if (reopen) {
      await page.closeTab();
      if (long) {
        await ui.send("Network.enable");
        await ui.send("Network.setCacheDisabled", { cacheDisabled: true });
        await ui.send("Network.setBlockedURLs", { urls: ["*deleted-scripts.js*"] });
      }
      await visit(ui);
      if (!await ui.until('!document.querySelector("#emptyDeleted").hidden', "Deleted scripts on the opening screen")) return;
      if (long) {
        await enter(ui, "#emptyDeleted");
        if (!await ui.until('document.querySelector("#deletedList").textContent.includes("Couldn’t read deleted scripts")', "blocked recovery module")) return;
        check(await ui.eval('!document.querySelector("#deletedList button")'), width + " cannot restore while the module is blocked");
        await ui.key("Escape", "Escape", 27);
        await ui.until('!document.querySelector("#deletedMenu").matches(":popover-open")', "closed to retry");
        await ui.eval("window.sameRecoveryPage = true");
        await ui.send("Network.setBlockedURLs", { urls: [] });
      }
      await enter(ui, "#emptyDeleted");
      if (!await ui.until('!!document.querySelector("#deletedList button")', "Restore row at " + width)) return;
      if (long) check(await ui.eval("window.sameRecoveryPage"), width + " retried without reloading");
    }
    const button = reopen ? "#deletedList button" : "#scriptList .scripts__recover";
    const focus = await ui.eval('document.activeElement.getAttribute("aria-label")');
    check(focus?.startsWith(action + " " + title), action + " has focus and names the script", focus);
    const { nodes } = await ui.send("Accessibility.getFullAXTree");
    check(nodes.some(n => n.role?.value === "button" && n.name?.value?.startsWith(action + " " + title) &&
      n.properties?.some(p => p.name === "focused" && p.value.value)), action + " keyboard focus in the accessibility tree");
    await capture(ui, "-before");
    const checkOutline = async label => check(await ui.eval(`(() => {
      const el = document.activeElement, style = getComputedStyle(el);
      const rect = el.getBoundingClientRect(), list = el.closest(".scripts").getBoundingClientRect();
      const edge = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return el.matches(":focus-visible") && parseFloat(style.outlineWidth) > 0 &&
        rect.left - edge >= list.left && rect.right + edge <= list.right &&
        rect.top - edge >= list.top && rect.bottom + edge <= list.bottom;
    })()`), label + " focus outline fits inside the list");
    await checkOutline(action);
    if (long) {
      await ui.eval(`(() => {
        const proto = FileSystemFileHandle.prototype, create = proto.createWritable;
        const wait = new Promise(resolve => { window.resumeRestore = resolve; });
        proto.createWritable = async function (options) {
          await wait;
          return create.call(this, options);
        };
      })()`);
    }
    await enter(ui, button);
    if (long) {
      if (!await ui.until('document.querySelector("#deletedList button:disabled")', "disabled while restoring")) return;
      check(await ui.eval(`(() => {
        const row = document.querySelector("#deletedList button"), label = row.querySelector(".scripts__action");
        const range = document.createRange();
        range.selectNodeContents(label);
        return row.getAttribute("aria-label") === "Restoring " + ${JSON.stringify(title)} &&
          row.getAttribute("aria-busy") === "true" && getComputedStyle(row).cursor === "default" &&
          label.textContent === "Restoring…" && range.getClientRects().length === 1 &&
          label.getBoundingClientRect().right <= Math.min(innerWidth, row.getBoundingClientRect().right);
      })()`), width + " shows the busy action with a full accessible title");
      await capture(ui, "-busy");
      await ui.eval("resumeRestore()");
    }
    if (!await ui.until(reopen ? 'document.querySelector("#deletedList .scripts__action")?.textContent === "Restored"'
      : '!!document.querySelector("#scriptNotice:not(:empty)")', action + " completed")) return;
    await capture(ui, "-after");
    if (long) {
      visible("long title", await ui.eval('document.querySelector("#deletedList button").getAttribute("aria-label")'), "Restored " + title);
      check(!(await ui.errors()).length, width + " no errors after retry", JSON.stringify(await ui.errors()));
      return;
    }
    if (!reopen) await checkOutline("Restored script");
    const stored = await ui.eval(`(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts");
      for await (const h of dir.values()) if ((await (await h.getFile()).text()) === ${JSON.stringify(words)}) return h.name;
    })()`);
    check(/^Morning walk-restored-[0-9a-f]{32}\.md$/.test(stored), action + " has a private name");
    if (reopen) {
      visible("status", await ui.eval('document.querySelector("#deletedList button").getAttribute("aria-label")'), "Restored " + title);
      await ui.key("Escape", "Escape", 27);
      await ui.until('document.activeElement === document.querySelector("#emptyReopen")', "closing the last restore focuses Reopen");
      visible("reopen", await ui.eval('document.querySelector("#reopenLabel").textContent'), "Reopen " + title);
      await enter(ui, "#emptyReopen");
    } else {
      visible("status", await ui.eval('document.querySelector("#scriptNotice:not(:empty)").textContent'), "Restored " + title);
      visible("recent", await ui.eval('document.querySelector("#scriptList .scripts__open:not([aria-current]) .scripts__name").textContent'), title);
      visible("accessible Delete", await ui.eval('document.querySelector("#scriptList .scripts__remove").getAttribute("aria-label")'), "Delete " + title);
      await enter(ui, "#scriptList .scripts__open:not([aria-current])");
    }
    if (!await ui.until('document.querySelector("#script").textContent.includes("Walk to the river.")', "opened verified copy")) return;
    visible("open script", await ui.eval('document.querySelector("#fileName").textContent'), title);
    visible("tab", await ui.eval('document.title.split(" · ")[0]'), reopen ? "Morning walk" : title);
    await menuOpen(ui);
    visible("current row", await ui.eval('document.querySelector("#scriptList [aria-current] .scripts__name").textContent'), title);
    await capture(ui, "-open");
    await ui.key("Escape", "Escape", 27);
    await ui.eval(`(() => {
      window.suggested = []; window.downloads = [];
      window.showSaveFilePicker = async o => { suggested.push(o.suggestedName); throw new DOMException("cancel", "AbortError"); };
      const create = URL.createObjectURL;
      URL.createObjectURL = blob => {
        if (blob.type === "application/zip") window.zipText = blob.text();
        return create.call(URL, blob);
      };
      document.addEventListener("click", e => {
        if (!e.target.matches("a[download]")) return;
        e.preventDefault();
        downloads.push(e.target.download);
      }, true);
      return true;
    })()`);
    await ui.until('!document.querySelector("[data-export=broll]").disabled', "B-roll restored");
    for (const kind of ["markdown", "camera", "prompter", "broll", "storyboard", "all"]) {
      await enter(ui, "#exportBtn");
      await ui.until('document.querySelector("#exportMenu").matches(":popover-open")', "Export open");
      if (kind === "markdown") await capture(ui, "-export");
      await enter(ui, "[data-export=" + kind + "]");
    }
    await ui.until("downloads.length === 5", "all download names");
    visible("Markdown suggestion", await ui.eval("suggested[0]"), title);
    visible("download names", await ui.eval('downloads.join("|")'), ["-camera.txt", "-prompter.md", "-broll.md", "-storyboard.html", ".zip"].map(end => "Morning walk" + end).join("|"));
    check(await ui.eval('zipText.then(text => !text.includes("-restored-") && ["Morning walk.md", "Morning walk-camera.txt", "Morning walk-prompter.md", "Morning walk-broll.md", "Morning walk-storyboard.html"].every(n => text.includes(n)))'), action + " ZIP entry names");
    await enter(ui, "#viewSwitch [data-view=board]");
    await ui.until('!!document.querySelector("#board .board__name")', "B-roll in storyboard");
    visible("B-roll list", await ui.eval('document.querySelector("#board .board__name")?.textContent'), "Morning walk-broll.md");
    await capture(ui, "-board");
    await enter(ui, "#board [data-act=save-list]");
    await ui.until("suggested.length === 2", "B-roll file picker");
    visible("B-roll suggestion", await ui.eval("suggested[1]"), "Morning walk-broll.md");
    check(!(await ui.errors()).length, action + " no browser errors", JSON.stringify(await ui.errors()));
  } finally { await page.close(); }
}

// SMOKE_ONLY=slash (or desktop, phone, edges, focus, samename, removed, deletesame, board, deletekept, boardcaret, opencancel,
// ownkeys, migrate, deletefirst, deleterecovery, reloadheld, migratefull, migratelist, movedcopy, migratedraft, copiesread, samekey,
// twotabs, handrace, handinuse, asidetwotabs, studio)
// runs one part.
const only = process.env.SMOKE_ONLY || "";
try {
  if (!only || only === "desktop") await run({ width: 1280, height: 800, label: "desktop", undoBy: "tag" });
  if (!only || only === "phone") await run({ width: 390, height: 844, label: "phone", undoBy: "key" });
  if (!only || only === "edges") await runEdges();
  if (!only || only === "slash") { await runSlash(1280, 800); await runSlash(390, 844); }
  if (!only || only === "focus") await runFocus();
  if (!only || only === "samename") await runSameName();
  if (!only || only === "removed") await runRemovedMidSave();
  if (!only || only === "deletesame") await runDeleteSameName();
  if (!only || only === "board") await runBoard();
  if (!only || only === "deletekept") await runDeleteKeptSameName();
  if (!only || only === "boardcaret") await runBoardCaret();
  if (!only || only === "opencancel") await runOpenCancelled();
  if (!only || only === "ownkeys") await runOwnKeys();
  if (!only || only === "migrate") await runMigrate();
  if (!only || only === "deletefirst") await runDeleteThenNew();
  if (!only || only === "deleterecovery") {
    await runDeleteRecovery(false);
    await runDeleteRecovery(true);
    await runDeleteRecovery(false, { compete: true });
    await runDeleteRecovery(true, { compete: true });
    await runDeleteRecovery(false, { fault: "readback" });
    await runDeleteRecovery(true, { fault: "quota" });
    await runDeleteRecovery(false, { fault: "interrupted" });
    for (const width of [1280, 390]) {
      await runRecoveryTitle(false, width);
      await runRecoveryTitle(true, width);
    }
    for (const width of [320, 390]) await runRecoveryTitle(true, width, true);
  }
  if (!only || only === "reloadheld") await runReloadHeld();
  if (!only || only === "migratefull") await runMigrateFull();
  if (!only || only === "migratelist") await runMigrateList();
  if (!only || only === "movedcopy") await runMovedCopy();
  if (!only || only === "migratedraft") await runMigrateDraft();
  if (!only || only === "copiesread") await runCopiesUnread();
  if (!only || only === "samekey") await runSameKey();
  if (!only || only === "twotabs") await runTwoTabs();
  if (!only || only === "handrace") await runHandRace();
  if (!only || only === "handinuse") await runHandInUse();
  if (!only || only === "asidetwotabs") await runAsideTwoTabs();
  if (!only || only === "studio") await runStudioReturn();
} catch (e) {
  check(false, "the check ran to the end", e.stack || e.message);
}
cdp.close();
console.log(failures ? `RESULT: fail several-scripts ${failures} failed` : "RESULT: ok several-scripts");
process.exit(failures ? 1 : 0);
