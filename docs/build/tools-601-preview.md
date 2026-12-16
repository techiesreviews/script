# TOOLS-601: a preview that follows dev

Lex (2026-12-12): reviewed code lands on `dev` and shows on its own preview address; live only when he says go. This is the Script part of card TOOLS-601.

## What it does

- https://preview-script.techies.tools is its own Worker, `script-editor-preview`, with its own relay and rooms. The same file holds both Workers (`wrangler.jsonc`, `env.preview`), and the live part is unchanged.
- The preview uses its own address everywhere. The editor takes the addresses for its agent, its relay and Share to edit from the page it is on. `scripts/preview.mjs` makes the preview's copy of `public/` and changes the four places that name the live address: the title, the canonical link, the Content-Security-Policy and the demo script. The connection prompt calls the preview's MCP entry `script-editor-preview`, so connecting an agent to it never replaces the live entry.
- A push to `dev` runs the unit tests, then uploads that same commit and opens the preview to confirm it answers with that version (`.github/workflows/checks.yml`). Failed tests or missing secrets leave the old preview up.
- The preview's top bar has one quiet line: "Preview" and the first eight characters of the commit, with the full ID on hover. The bar is 1rem taller for it, so it covers nothing. Live and a local copy never show it.
- The preview asks search engines not to list it.
- `kit deploy COMMIT` takes the commit Lex tried, refuses when `main` holds other files, prints the live version for the way back, and uploads a clean copy of that commit. `docs/preview.md` has the steps to live and back.

## Browser check

At 1280, 390 and 320 px, with the start page, the demo script and the storyboard, on a local copy and on the preview: the label shows on the preview only, nothing is covered, nothing scrolls sideways, and the parts that stick under the bar still meet its edge.

Evidence: `docs/agents/evidence/tools-601-browser.txt`.

Feature list: updated (`docs/features.md`, Top bar and export).

## Done

Tried on the real preview on 2026-12-12, updated by hand from this branch:

- The address answered with the commit that was uploaded, first a32cdc64, then 81422ec5 (`scripts/preview.mjs check`).
- Connecting an agent, Share to edit with a guest, pictures and the exports all worked there, at 1280 and 390 px.
- The way back: a rollback to the first version answered as a32cdc64, and a second one put 81422ec5 back.
- The live Worker kept its version and its page through all of this.

Not tried yet: the automatic update. It runs for the first time on the push to `dev` that merges this, and it needs the two GitHub Actions secrets.
