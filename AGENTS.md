# script-editor (script.techies.tools)

A very simple, clean editor for video scripts: open a Markdown script, edit it, and it saves itself; the person's own agent (over MCP) answers asks on selected text, plans B-roll and works on the script with them.
What it does, feature by feature: `docs/features.md`; Lex's dated choices there stand until he changes them. Add to it when a step changes what the person sees.
What things are called: `docs/words.md`. Use those words in screens, docs and messages to Lex; in code keep the `code:` name the list gives where there is one, and use the list's word for new names. Add a word there when a step brings in a new thing a person sees.
Glossary and decisions: `GLOSSARY.md` (what the ideas mean; it must agree with `docs/words.md`) and `docs/adr/` (choices that are hard to undo, with who decided and when). Read them before changing how the editor works.
States and moves (saving, unsaved words, asks, the relay and more): `docs/state-machines.md`. A change that adds, removes or guards a state or a move updates its table there.

Owner: Lex (non-technical; explain in plain words). The approved mock-up and the plan are kept outside this repository; this file, `docs/features.md`, `docs/words.md`, `docs/data-shape.md` and the code are the reference here; build steps are in `docs/build/`.

## Rules

- **No paid usage.** There are no built-in AI API calls, ever. All AI work is done by the person's own agent through MCP. Cloudflare free plan only: Workers, static assets, and SQLite-backed Durable Objects for the live relay and for the rooms of Share to edit.
- **Scripts stay with the person.** Files are opened and saved in the browser (File System Access API, with download as a fallback); new scripts live in the browser's private file system until moved to a file (step J). The relay passes asks and answers between the tab and the agent and never stores script text.
- Every stored note has an expiry date and cleans itself; keys carry their birth date. Each Durable Object sets an alarm for its note's end and empties itself with `deleteAll()`; agent tokens are made by the Worker with its own time inside (`docs/data-shape.md`). Notes written before 2026-10-28 get their alarm only when they are used again (`docs/build/handoff.md`).
- Address: https://script.techies.tools (Lex approved 2026-10-28; workers.dev stays as a fallback). Search engines may list the site (Lex, 2026-10-28); HTTP answers from `/api/` and `/mcp` stay `noindex`. Live only when Lex says go (Lex, 2026-12-12; this replaces his standing OK of 2026-10-28). Lex tries `dev` on https://preview-script.techies.tools, which updates itself (`docs/preview.md`). Pushing to GitHub needs no go: changes land on `dev` through `scripts/agents/kit pr` and reach `main` through `scripts/agents/kit pr --release --base main`, and `kit deploy` runs from `main` after the release, with the commit Lex tried (it starts with `kit release-check`; `docs/agents/kitchen-extras.md`).
- Never touch the Native Site Editor repos or its live site. Copy its approach (agents over MCP, asks like its "pins for asking agents", caret and edit-bar look), not its code.
- No toasts and no explainer text: the interface shows what happens where it happens. Calm neutral look in light mode and Techies Reviews night blue in dark mode, with the warm orange `#ff6a3d` as the only accent. CSS follows the good-css skill: logical properties, oklch colours, hover inside `(hover: hover) and (pointer: fine)`, motion inside `prefers-reduced-motion: no-preference`.
- Working together is built in step D: Share to edit, other people's carets and the undo on name tags (`docs/together.md`). The host's file stays the only copy; a room passes changes and carets between tabs and never stores script text. Guests' asks, the agent's caret, B-roll and `/` parts for guests are built too (step D2); `docs/data-shape.md` describes the shared asks.

## Agent Kit

Read `docs/agents/agent-scripts.md`. Run `scripts/agents/kit help` and `scripts/agents/kit doctor` before you change code, and `scripts/agents/kit specs` before you hand over.

Kitchen rulebook: `scripts/agents/kit rulebook` (stations, who decides, builder and reviewer pins; this project's extras are `docs/agents/kitchen-extras.md`).
Agent commands: `scripts/agents/kit --help`; `scripts/agents/kit <command> --help` for one.

## Messages to Lex
<!-- messages-to-lex:start v2 -->
- Only what matters to him. Start with the question, or what he must do (test, do or answer).
- Number the choices. Add a recommendation when it fits.
- Short, plain, full sentences (he is not technical), under 120 words. He asks if he wants more context.
- Leave out internal process (review rounds, waivers, SHAs, file paths) unless he must act on it.
- Example: "Shall I remove the old export button? Both buttons do the same. I recommend removing it."
<!-- messages-to-lex:end -->

Review loop: `scripts/agents/kit rulebook`, section "Review loop" (3 fix rounds, 5 only for risk; stop when only nits are left; one reviewer; a findings ledger in the PR).
