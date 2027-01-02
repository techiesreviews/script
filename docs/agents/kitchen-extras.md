# Kitchen extras: script-editor

`scripts/agents/kit rulebook` prints the shared rulebook, then this file. Where they differ, this
file wins. The project's own rules are in `AGENTS.md`; the build steps are in `docs/build/`.

## Branches, checks and the shared file

- **Landing branch `dev`, release branch `main`** (`branches` in `scripts/agents/kit.json`; Lex,
  2026-10-31, `docs/build/step-o-land-on-dev.md`). The GitHub repo is `techiesreviews/script`.
- **Landing:** a change lands on `dev` through `scripts/agents/kit pr` (its own branch, a PR into
  `dev`, the review attached, merged when it passes), never a raw `git push`. `main` only takes
  `dev`, through `scripts/agents/kit pr --release --base main` (the kit refuses `--release` without
  `--base main`). GitHub runs `.github/workflows/checks.yml` (the same unit tests, Node 24, no
  secrets) on every pull request and on every push to `dev`; a push to `dev` that passes then
  updates the preview (`docs/preview.md`). `kit pr` also runs
  `checks.test` here and lands after the review and the green GitHub check. `branches.ci` (`dev`) is
  the branch `kit wait ci` watches when no PR is named.
- **Checks:** `checks.test` is `node --test tests/*.test.mjs`; run it through `kit specs` before
  every hand-over and before `kit review`. `checks.doctor` adds the Claude CLI and a `node --check`
  of every JavaScript file to `kit doctor`.
- **Own commands** (`scripts/agents/project.d`):
  - `kit specs [FILE...]`: the unit tests, evidence in `docs/agents/evidence/specs.txt` (results
    only, no timings, so it changes only when a result changes).
  - `kit deploy COMMIT`: the live site, https://script.techies.tools, and the workers.dev fallback,
    with wrangler, at the commit Lex tried. Not the preview; it starts with `kit release-check` and
    never pushes to GitHub.
- **Shared file:** none is set. `public/app.js` is the big file most steps touch; two builders in
  it at once should expect to merge.
- **Docs the shared rulebook names:** no runner guide, issue tracker guide or UX rulebook. A change
  Lex asks for is a step file `docs/build/step-<letter>-<slug>.md` opening "Lex (YYYY-MM-DD): …"
  (`docs/build/README.md` lists them); what the editor does is in `docs/features.md`; the UX rules
  are in `AGENTS.md` (Rules). Dated to-dos are written as a line `Due YYYY-MM-DD: <what>`.

## Visible changes

- **Feature list:** `docs/features.md` (`featureList`; `paths.visible` is `public/`). `kit pr` stops
  a change in `public/` that does not update it, unless the step's `## Done` says
  `Feature list: no change (<reason>)`. `kit ux` reads its own list,
  `docs/agents/features.md`; it has no pictures of this project yet.
- **Motion:** a `requestAnimationFrame`, `setInterval` or `.animate(` that is real motion carries
  `// motion-exception: <reason>` on its line or the line above.
- **Screenshots and real input:** start the site with
  `scripts/agents/kit bg dev -- npx --yes wrangler@4 dev --port <free port>` and headless Chrome
  with `kit bg` too, drive it over CDP (desktop and 390 px phone width), stop both with
  `kit bg --stop <name>`; never `pkill` a pattern that matches your own shell. Evidence: `docs/agents/evidence/step-<x>-browser.txt`.

## After a merge

- The push to `dev` updates https://preview-script.techies.tools after the tests; Lex tries the change
  there. Look at that run: when the preview job is red, read the version in the preview's top bar before you
  retry, since only the last check may have failed (`docs/preview.md`).

## Release

- **Live only when Lex says go** (Lex, 2026-12-12; this replaces his standing OK of 2026-10-28). After
  his go: `kit pr --release --base main`, then `scripts/agents/kit deploy`, run from `main` after the release,
  with the full ID of the commit he tried; its `RESULT: ok deploy …` line is the evidence. The steps and
  the way back are in `docs/preview.md`. `kit deploy` starts with `scripts/agents/kit release-check`, so
  it refuses changed and untracked files outside `.scratch/` and anything that is not exactly
  `origin/main`; it then refuses when `main` differs from that commit. `docs/build/handoff.md` records what is live.

## Other

- Never touch the Native Site Editor repos or its live site (`AGENTS.md`).
- **Pins** (the same as the shared table, kept here on purpose):

| Role | Model | How |
| --- | --- | --- |
| Review, every change | `claude-opus-5-5`, medium | `scripts/agents/kit review --commit <SHA> --ticket docs/build/<step>.md` |
