// Pieces that several unit tests share.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const APP = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// A function as app.js has it.
export function functionSource(name) {
  const start = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(APP)?.index;
  assert.notEqual(start, undefined, name);
  return APP.slice(start, APP.indexOf("\n}", start) + 2);
}

// A Durable Object's context, in memory: its storage, its alarm and its sockets.
export function fakeCtx() {
  const data = new Map();
  const sockets = [];
  const ctx = {
    alarm: null,
    puts: 0,
    storage: {
      get: async (k) => structuredClone(data.get(k)),
      put: async (k, v) => { ctx.puts++; data.set(k, structuredClone(v)); },
      setAlarm: async (t) => { ctx.alarm = t; },
      getAlarm: async () => ctx.alarm,
      deleteAlarm: async () => { ctx.alarm = null; },
      deleteAll: async () => { data.clear(); ctx.erased = true; },
      data,
    },
    sockets,
    acceptWebSocket(ws, tags) { ws.tags = tags; sockets.push(ws); },
    getWebSockets(tag) { return sockets.filter((s) => !s.closed && (!tag || s.tags.includes(tag))); },
    setWebSocketAutoResponse() {},
  };
  return ctx;
}
