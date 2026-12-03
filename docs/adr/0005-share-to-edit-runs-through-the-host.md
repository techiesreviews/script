# Share to edit runs through the host's tab and stores no script text

When a script is shared, the host's open tab is the source of truth: it orders everyone's edits and keeps saving to the host's file, which stays the only copy. The server only passes messages between the people editing, keeps a few hashes and dates, and erases them 7 days after the sharing ends. We accepted that sharing stops when the host closes the tab, in exchange for keeping ADR 0002 (no script text on the server) and the free plan.

Status: accepted (follows Lex's plan decision A of 2026-10-28, scripts stay files, `docs/build/handoff.md`; built in step D, `docs/build/step-d-together.md` and `docs/together.md`; Lex's decisions of 2026-10-28 keep whole-script jobs host-only).

## Considered options

- A server copy that guests edit: rejected; it would store script text and outlive the host's file.

## Consequences

- Guests cannot save, export, share or start whole-script jobs; their asks go to the host's agent (Lex, 2026-10-28, `docs/build/handoff.md`).
- Sharing ends 30 seconds after the host's tab is gone; at most 20 guests join.
