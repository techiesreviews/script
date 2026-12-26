# Script editor: code cleanup of 26 December 2026

Lex asked for this cleanup. One agent found each item and a second one tried to prove the code is needed; the 226 items here survived that. Nothing an editor user sees or does changes.

## Changes

- Code nothing uses is gone, and guards for cases that cannot happen.
- Repeated code is written once, in the editor, the Worker, the tests and the browser checks.
- Comments that no longer fit the code are corrected.
- CSS that changes nothing is gone.
- The browser checks share `scripts/lib/` (the Chrome connection, the agent's calls, the demo word, a new script). The unit tests share `tests/helpers.mjs`, `tests/startup-graph.mjs` and `tests/fixtures/cloudflare-workers.mjs`.

The version number between the page and its B-roll part stays 8. The page no longer hands over one unused function, and tabs on the live version still have everything the new part uses, so nobody has to reload.

## Tests taken out

Each was broken on purpose in a copy; another test failed on its first run.

- "bold words are read from the start, with no switch": covered by the cue tests in `tests/cues.test.mjs`, such as "agent: list_cues lists each cue with its id, section and the words around it".
- "the prompter file holds plain words": covered by "export: the prompter file strips cues".
- "resolveFolderFilePath maps known roles, pictures, and receipt cleanly": covered by "6-folder routing: writeFolder routes all script, cue, B-roll, link and picture files into 05 Script and notes/", which now checks the exact place of each picture, and by the flat-folder tests.

## Checks

- Unit tests: 974 pass (977 before, less the three above).
- Computed styles before and after, at 1280, 700 and 390 px, light and dark: 22,860 compared, no difference.
- Browser checks: the old and the new scripts give the same results on the new code.
- Two browser checks already fail on `dev` before this change, in the same way: "A comes back at its scroll place with its caret" in `scripts/smoke-several-scripts.mjs` (1280 and 390 px), and "the bar comes on release" at 1280x800 in `scripts/smoke-keep-all.mjs`. This change leaves them as they were.
- `scripts/smoke-rare-parts.mjs` failed five checks once, at 390 px, while other checks used the same Chrome; it passed twice on its own.

## Done

Feature list: no change (code cleanup only; the editor's controls, words, look and behaviour stay the same)
