Lex (2026-12-10, Orbit TOOLS-586): the agent connection should not run out after 8 hours. A connection stays until Disconnect, survives a page reload, and the first pairing needs no click from me.

# Step AF: a lasting pairing with your agent

Lead (2026-12-10, Orbit TOOLS-586, follows TOOLS-584): replace the 8-hour token with a pairing that lasts while the editor is used, can be ended at once with Disconnect, and can be started by the fleet bridge with a one-time link. Close the minting of tokens without the tab. Behind the scenes: no prototype; Connect and Disconnect look and sit as before.

## What it does

- **A pairing of two keys** (`public/agent-link.js`, no DOM). **Wait for MCP** makes a pairing: one id and two secrets, a key for the tab and a key for the agent (`sp1.<id>.<secret>`). The relay room is named after the hash of the id; the relay keeps only the hashes of the two keys, never the keys. `parsePairKey` accepts only well-formed keys, so the old 8-hour tokens (`se2.…` and 43-character keys) are refused before any relay is touched.
- **A life that moves with use** (`worker/relay.js`). The first tab socket starts the pairing with a 60-day idle life (`PAIR_IDLE_MS`). Each time the tab opens its socket, the end moves to 60 days on (written at most once an hour). The agent's calls and its check do not move it, so a pairing nobody opens the editor for ends. The alarm checks the end: a tab still open extends it; otherwise the pairing ends as expired.
- **Disconnect ends it for good.** **Disconnect MCP** revokes the pairing at once: waiting calls are refused, the agent hears it was disconnected, and the relay keeps only a note that the pairing is gone, with the hash of its agent key. The same keys can never start it again; the agent's calls get 401 with `blocked: true`, so a bridge stops instead of retrying.
- **The no-login minting hole is closed** (`worker/index.js`). `POST /api/agent-token` no longer hands out keys. With the agent key as a Bearer it is the agent's check that its pairing still holds: 200 `{ ok: true, expiresAt }`, 401 with `blocked: true` once revoked or expired, 401 without a valid key, 403 for a foreign Origin, 405 for anything but POST. It does not extend the life.
- **A reload keeps the connection** (`public/app.js`). The tab keeps `{ key, agent }` under `script-editor:agent` and opens the relay again with it after a reload; there is no 8-hour timer and no token fetch any more. A tab whose key the relay refuses (4003: disconnected elsewhere, expired, or not this browser's) forgets it and is back to not connected. The newest tab still takes the calls and an older one hears 4001.
- **First pairing without a click.** A link `https://script.techies.tools/#pair=<agent key>` (the bridge opens it with xdg-open in Vivaldi) makes the tab adopt that pairing when it has none, and the link is wiped from the address bar. A link that arrives while another pairing is kept is held as an offer and adopted only if the kept one is refused. Shared rooms and guests ignore the link.
- **B-roll pictures** (`public/broll-app.js`) address the relay by the pairing's id hash, as the relay does.
- **Smoke scripts** (`scripts/smoke-*.mjs`) pair through `newPairing` instead of fetching a token; `smoke-relay` also checks the check step, a revoked pairing, the 4001 rule and keys that don't belong together.
- **Docs**: `docs/data-shape.md` ("Agent connection"), `README.md` (a connection lasts until Disconnect or 60 days unused), ADR 0002 (what an ended pairing leaves behind).

## Checks

- `tests/worker-relay.test.mjs`: the first tab makes the pairing from hashes with a 60-day life; daily use past a 9-hour gap, reloads and past 60 days; the tab extends at most hourly and the agent never; an open tab is extended by the alarm; 60 days without the tab ends it and its keys can't bring it back; a pairing past its time is ended by the next tab; Disconnect ends it at once for good; a revoke with no pairing writes nothing; a wrong or missing tab half is refused as invalid; the newest tab takes the calls and the older one hears 4001; the agent's name reaches a returning tab; old 8-hour notes are erased; `/api/relay` passes hashes only and refuses missing, malformed, mixed or 8-hour keys; `/api/agent-token` no longer hands out keys; `/mcp` refuses 8-hour tokens without touching a relay.
- `tests/mcp.test.mjs`: an old 8-hour token or a malformed key is refused without asking the relay; a disconnected pairing answers 401 with `blocked`.
- `tests/connection-prompt.test.mjs` and `tests/review-fixes.test.mjs`: the pairing's keys, its idle life and the no-asks answer come from `public/agent-link.js`; one id with a separate secret for each half; only well-formed keys parse; `#pair=` gives the key and anything else gives nothing.
- Tests first: `kit unit --affected` failed 8 of 15 files before the change; after it, 144 of 144 pass in 9 files.
- `scripts/smoke-relay.mjs` against `wrangler dev`: ok. Browser smokes `smoke-csp` (51 ok), `smoke-several-scripts` (184 ok), `smoke-broll-lazy` (91 ok) and `smoke-keep-all` (932 ok, 2 failing, the same 2 on dev at 0582f59 without this change). Output in `docs/agents/evidence/tools-586-browser.txt`.

## Done

- Feature list: no change (Connect and Disconnect look and sit as before; the connection now lasts and survives a reload, which the README says).
