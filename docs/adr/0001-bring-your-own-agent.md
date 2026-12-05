# Everyone brings their own agent; the editor never calls an AI itself

All AI work in the script editor is done by the person's own agent, connected over MCP. The editor and its server make no AI calls of their own and have no paid AI usage, ever. We accepted that a person without an agent gets no AI help, in exchange for no running cost, no AI keys to guard and no AI vendor chosen for the person.

Status: accepted (Lex, 2026-10-28, plan decision A; `docs/build/handoff.md`, "Lex's decisions, 2026-10-28"; rule "No paid usage" in `AGENTS.md`).

## Consequences

- Every AI feature is done by the person's agent: asks wait for it to take and answer them, and its tools act only when it calls them; nothing happens while no agent is connected.
- The agent's name and logo, not the editor's, sit on its changes and its caret.
- The server stays on the Cloudflare free plan: it relays asks and answers and does no AI work.
