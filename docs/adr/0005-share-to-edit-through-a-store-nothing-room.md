# Share to edit runs through the host's tab; the room stores no script text

When a script is shared, the host's open tab is the source of truth: it orders everyone's edits and keeps saving to the host's file, which stays the only copy. The room on the server only passes messages and stores a few hashes and dates, and is erased 7 days after it ends. We accepted that sharing stops when the host closes the tab, in exchange for keeping ADR 0002 (no script text on the server) and the free plan.

Status: accepted (step D, `docs/build/step-d-together.md`; `docs/together.md`).

## Considered options

- A server copy that guests edit: rejected; it would store script text and outlive the host's file.

## Consequences

- Guests cannot save, export, share or start whole-script jobs; their asks go to the host's agent (Lex, 2026-10-28, `docs/build/handoff.md`).
- The room ends 30 seconds after the host's tab is gone; at most 20 guests join.
