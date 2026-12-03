# The script editor is its own site, not a mode of the Native Site Editor

The script editor lives at its own address (script.techies.tools) with its own code. It copies the Native Site Editor's approach where that helps, never its code. We accepted some repeated work in exchange for a small, simple editor that can change without touching the Native Site Editor.

Status: accepted (Lex, 2026-10-28, plan decision A, `docs/build/handoff.md`).

## Consequences

- Share to edit is kept in its own folder with a documented boundary, so the Native Site Editor could copy it later (`docs/together.md`, "How the Native Site Editor would plug in").
- Changes to the Native Site Editor never need a change here, and the other way round.
