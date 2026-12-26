// The agent's tool calls over /mcp, shared by the browser checks.

// One counter per check: each call gets its own id. Gives the whole answer.
export function toolCaller(base) {
  let rpcId = 0;
  return async (token, name, args) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
      signal: AbortSignal.timeout(15000),
    });
    return res.json();
  };
}
// Gives the answer's text; an error answer throws.
export function textCaller(base) {
  const call = toolCaller(base);
  return async (token, name, args) => {
    const body = await call(token, name, args);
    const text = body?.result?.content?.[0]?.text ?? "";
    if (body?.result?.isError || body?.error) throw new Error(`${name}: ${text || JSON.stringify(body.error)}`);
    return text;
  };
}
