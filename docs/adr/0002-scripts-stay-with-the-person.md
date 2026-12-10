# Scripts stay files with the person; the server never stores script text

A script is a plain Markdown file on the person's computer, opened and saved by the browser, or kept in the browser's own private storage until it is moved to a file. The relay to the agent and the Share to edit room pass messages only and never store script text. We gave up server-side features that need the text (history, search, sync across devices) so that the person keeps their words and the site has nothing of theirs to lose.

Status: accepted (Lex, 2026-10-28, plan decision A, `docs/build/handoff.md`; browser scripts by Lex, 2026-10-29, `docs/build/step-j-browser-scripts.md`; rule "Scripts stay with the person" in `AGENTS.md`).

## Considered options

- Scripts stored on the server: rejected; it would hold every person's words and need accounts.
- Files only, with no browser storage: replaced by step J, because a new script needed a place to save before the person picks a file.

## Consequences

- Saving, the "file changed on disk" question and safety-net copies all work against the person's own file.
- Every note the server keeps is small and expires (relay notes after 60 days without use, ended rooms after 7 days), with one exception: an ended pairing leaves a note that it is gone, with the hash of its agent key, kept for good so the key can never start it again.
- A browser that cannot write files downloads a copy instead.
