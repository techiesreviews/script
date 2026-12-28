// The Chrome DevTools connection that the browser checks (scripts/smoke-*.mjs) share. Each check keeps its own pages'
// settings, listeners and key presses.
import { setTimeout as sleep } from "node:timers/promises";

// Connects to the headless Chrome on this debugging port. `send` refuses when Chrome gives no answer in 20 seconds.
export async function connectChrome(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const cdp = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { cdp.addEventListener("open", resolve); cdp.addEventListener("error", reject); });
  let nextId = 0;
  const waiting = new Map();
  cdp.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (!m.id || !waiting.has(m.id)) return;
    const { resolve, reject } = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Chrome didn't answer ${method}`)); }, 20000);
    waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return { cdp, send };
}

// A new tab in this browser context, with its own `send` and `eval`.
export async function attach(send, browserContextId) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const target = {
    targetId,
    sessionId,
    send: (method, params) => send(method, params, sessionId),
    async eval(expression) {
      const r = await target.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
  };
  return target;
}

// Makes a tab's `until`: true once the expression holds; after `ms` it calls timedOut(label) and gives false.
export const untilOn = (target, timedOut, ms = 8000) => async (expression, label, wait = ms) => {
  const end = Date.now() + wait;
  for (;;) {
    // A page still navigating has no elements yet: keep waiting.
    if (await target.eval(expression).catch(() => false)) return true;
    if (Date.now() > end) { timedOut(label); return false; }
    await sleep(60);
  }
};

// The middle of an element, after bringing it into view.
export async function spotOf(target, selector) {
  const box = await target.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!box) throw new Error(`nothing to press: ${selector}`);
  return box;
}
export async function pressAt(target, spot) {
  for (const type of ["mousePressed", "mouseReleased"]) await target.send("Input.dispatchMouseEvent", { type, ...spot, button: "left", clickCount: 1 });
}
export const click = async (target, selector) => pressAt(target, await spotOf(target, selector));
