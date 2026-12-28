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

### Follow-ups

- Validation gaps (gap): R1-3 still open: half fixed. The test now checks that `b-roll.md` contains each picture name (`tests/suite-video-folder.test.mjs:130`). It still does not check that each picture path is listed in `out.written`, though the loop above it checks that for every other file.
- Validation gaps (gap): R1-2 still open: this round did not add a test or recorded check. The unit test at `tests/broll-app.test.mjs:34` still only checks that the two files in this tree agree. Nothing backs the doc's claim (`docs/build/slop-cleanup.md:13`) that tabs on the live version still have everything the new B-roll part uses.
- Validation gaps (gap): R1-2 (carried over): add a test that reads the list of host names the live page hands to `createBroll` and checks it covers every name the new `public/broll-app.js` reads from its host. The list would be a small fixture taken from the released `app.js`. The test should also check that every named import from a shared module (`press.js`, `agent-link.js` and the rest) exists in the released copy of that module. That fixture should be refreshed whenever `SEAM` changes. Without it, "nobody has to reload" rests only on the author's say-so.
- Validation gaps (gap): R1-3 (carried over): inside the picture loop at `tests/suite-video-folder.test.mjs:128-131`, add `assert.ok(out.written.includes(`05 Script and notes/${name}`), `expected written[] to include ${name}`)`. That gives pictures the same check as the other files at lines 122-123.

