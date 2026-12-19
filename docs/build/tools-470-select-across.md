# TOOLS-470: select all the text on the page, not just one paragraph

Lex approved the sketch on 2026-11-26 (`/home/ubulex/Projects/fleet/inbox/script-editor-TOOLS-470-prototype-2026-11-26/`). Cleared for main: Lex's go of 2026-11-26 ("you can publish them directly now").

## Why the browser could not do it

Each block of the script is its own editing area (`contenteditable="plaintext-only"`), so the browser's selection stops at the block's edge. Turning the whole script into one editing area would touch every part of the editor (asks, bold words, links, shots, the shared rooms), so the editor keeps a selection of its own instead.

## Change

- `public/span.js` (pure, no DOM): a span is `{ from: { id, offset }, to: { id, offset } }` in reading order, in content offsets. `spanOf` makes one from two points (null inside one block, which stays the browser's); `spanParts` lists the blocks it touches; `spanCopy` gives the words only (bold marks and link addresses dropped, as the spoken view reads them) with a blank line between blocks; `replaceSpan` joins the ends with what was typed, settles bold marks and links as a one-block deletion would, keeps a heading on one line, and refuses (returns null) an edit whose settled marks would turn the line into another kind of block, as one-block edits are refused; `followShots` says where shots on removed blocks go (the joined block, or the next spoken paragraph when the join is not spoken).
- `public/app.js`: a mouse press in a block starts a drag; once the pointer reaches another block the span is drawn with the CSS Custom Highlight API (`::highlight(span-selection)`), and the browser's own selection inside the first block is hidden. The page scrolls near the top bar and the window's end while the button is held. Keys, `beforeinput`, copy, cut and paste are caught while a span is drawn: delete, cut, typing, Enter, paste and composed text replace it in one Undo step (`checkpoint("span")`), which also carries the span (`span`/`otherSpan`) and the shots' places (`shots`) so Undo puts the span back and the shots where they were. Arrows, a click or Escape end it. Asks covered by the span close; asks after it in its last block follow their words.
- `public/broll-app.js` (seam 5): `followSpan` and `placeShots` move shots and write their new Over to the list in one queued change (failures open the shot's card with "Not saved", as other list writes do); a moved shot shows "Moved here" and the orange frame until the next change that moves shots (a drag, or another span edit). Undo and Redo call `placeShots` with the other side.
- `public/app.css`: the highlight colour (the accent at 28%), no native selection or caret while a span shows, the "Moved here" note.

The sketch's bottom status line is not built: the project has no explainer text or toasts.

After the second look (round 1):

- The notes folded away at the top are never part of a span, even from a drag that starts on the title (`spanOf(..., { hidden })`).
- A paste with no text (only a picture) leaves the span and the words as they were.
- Each shot write checks, in its turn in the list's queue, that the list still holds the Over its step started from (`expect`), so Undo and Redo pressed while earlier saves wait end with the last step's Over. Each step records the list it belongs to (`token`); after another list is opened, Undo leaves that list's shots alone.
- An edit from another tab that reaches a block of the span, or adds or joins blocks, ends the span (`spanTouched`), so its offsets never point at other words.
- Composed text (an accent or an input method) joins the span's Undo step: one Undo takes back both.

After the review (round 1):

- A drag that slips into the gap just past its paragraph, before reaching any word of the next one, stays the browser's own selection in that paragraph (`spanFarEmpty`).
- A right-click on a block the span covers keeps it (the menu's Copy); any other right or middle press ends it. A spelling fix picked from the menu ends the span and fixes only its word. On Linux a middle click then pastes the browser's own selection where it was pressed, as it does anywhere.
- The composed text's grouping ends when the composition ends or a plain key comes, so later typing is its own Undo step.
- With Ctrl or Cmd held, only bold, italic, underline and link keys are held back over a span; Ctrl/Cmd+Backspace and Delete delete it; copy, cut, paste, save and the browser's own keys go on.
- Bold and links are settled only when the joined block is a paragraph, as one-block edits do; in a list, code or a reminder the marks are plain text.
- Enter (or a paste with blank lines) over a span: shots on the last block go with its words to the new block, and stay at the join when none of its words are left.

After the review (round 2):

- A shot a span edit, its Undo or its Redo placed stays where that step put it until the step's save has landed (`broll.placing`): an earlier save landing first leaves it as it shows, and its own save keeps its paragraph even if the words changed meanwhile (with "Check") or an earlier paragraph says the same.

After the review (round 3):

- Undo or Redo of a span edit leaves alone a shot that was changed since (moved on its own, or by the agent): it stays where that newer change put it, on screen and in the list. A save that finds the list holding another Over for the shot shows the shot where the list puts it.
- A paragraph selected from its very start into a section title becomes that title; its own shots go to the next spoken paragraph, as the shots of the removed blocks do, and Undo puts them back.

After the review (round 4):

- A change the span did not make (the agent's answer, an edit from another tab) to a block it covers ends the span before any key, copy, cut or paste acts on it, so its offsets never point at other words.
- After a shot's save failed, the shot stays where it shows while the list still holds its Over from before (`broll.unsaved`), and the next span edit's save replaces that Over; another Over in the list (saved, or changed by the agent) wins.
- A Redo that takes out again the paragraph a shot was moved onto since puts the shot at the join with "Moved here" instead of leaving it on no paragraph. A shot that Undo or Redo leaves where a newer change put it shows no "Moved here".
- A last paragraph selected up to its closing bold marks has no words left, so its shots stay at the join.

## Limits

- Shared scripts had no selection across paragraphs until TOOLS-478 (below). While the host's room is still starting (`spanWaits` in `public/app.js`) no drag starts a span, and a span drawn before sharing goes when Share is pressed.
- Touch screens and browsers without the Highlight API keep the old one-paragraph selection.

## TOOLS-477 (after the merge, 2026-11-26)

- Shared scripts: the span was off in a room (TOOLS-478 turned it on).
- Enter over a span that ends at the end of a last word that is a link (`Second [two](https://example.com)`): the hidden address is not words left, so the paragraph's shots stay at the join (`wordsAfter` in `public/span.js` counts only the spoken letters and digits of a paragraph).
- A moved shot keeps its orange frame under the mouse (`app.css`, the hover rule covers `[data-moved]` as it did `[data-lit]`).
- Tests first: a `span.test.mjs` case (the linked last word) failed first (`rest` was true), then passed. Two browser checks failed first: the moved shot under the mouse showed the thin grey frame (`oklch(0.84 0 none) 0px 0px 0px 1px inset`), and in a shared script the host's drag drew a span over three paragraphs; both pass after the fix, 36/36 at 1280 and 390 px at that point (`docs/agents/evidence/tools-470-browser.txt`). Headless Chrome reports no mouse unless started with the `--blink-settings` flags named at the top of `scripts/smoke-select-across.mjs`; the mouse-over check refuses to run without them.
- After the review (round 1): the gate holds from the moment Share is pressed, not only once the room runs: a span drawn before sharing, with Share pressed from the keyboard, still deleted three paragraphs while the room was starting (`RESULT: fail tools-470-browser host: Delete after sharing leaves the other paragraphs`), then passed with `together.sharing` in the gate. The guest's leg has its own red run (the gate off for guests only: the guest's drag drew a span over three paragraphs). Two dead branches for spans in a room were removed from `applySpan`. When the span joins into a section title, nothing settles a link, so its literal address counts as words left (`wordsAfter` takes the joined block's kind); a `span.test.mjs` case for it failed first, then passed. The browser run is 36/36 at 1280 and 390 px.
- After the review (round 2): a span drawn before sharing goes off the screen inside the Share click (the adapter's `renderTop` hook also repaints the span, and `paintSpan` drops it in a shared script); the browser check failed first with that part of `paintSpan` turned off (three paragraphs still highlighted), then passed, 36/36. A `span.test.mjs` case covers a list (kept as plain text) that ends in a link, joined into a paragraph: the paragraph settles the link, so no words are left and the list's shot stays at the join; it failed on the code before TOOLS-477 (`rest` was true), then passed.
- After the second look (GPT): `wordsAfter` reads whole characters, so a letter outside the basic range (Adlam, two code units) left after the span counts as words and its shot goes with it after Enter; the `span.test.mjs` case failed first (`rest` was false), then passed.
- After the PR's second look (GPT, twice, and the PR's Claude review): the words left are read where they end up, after the caret in the block it is in once the edit is done (Enter or a paste with blank lines puts them in a new block), so what was put in never counts. A reference line (`- Reference: …`, not spoken) cut at its `- ` becomes spoken words; a word that would sit inside a reference's address when joined is a paragraph of its own after Enter or such a paste; a bare address that would follow `- Source: ` when joined is spoken words after Enter. Each `span.test.mjs` case failed first (`rest` was false), then passed; the earlier cases (a linked last word, a section title, a list, Adlam) still pass. A browser check that a drag selects across paragraphs again once sharing stops guards what already worked; the run is 38/38 at 1280 and 390 px.

## TOOLS-480 (release review, 2026-11-26)

- R1-2: whole paragraphs selected from the very start of the first and deleted, cut or split with Enter left that paragraph empty, and `followShots` moved the shots onto it; `followSpan` then wrote `Over ""`, which matches nothing, so the shot fell off the script at the next read. Now a paragraph with no words counts as not spoken in `followShots` (the shots go to the next paragraph with words, or with the words Enter moved), and `overOn` in `public/broll-app.js` (used by `followSpan` and `placeShots`) keeps the shot's own Over when a new quote would match nothing.
- R1-3: the copy, cut and paste handlers act on the span only when the event comes from inside `#script`; in the shot card (opened by a failed save while a span is drawn) they are the field's.
- Tests first: two `span.test.mjs` tests (Delete over whole paragraphs from the start; Enter from a paragraph's start) and one `broll-move.test.mjs` test (`followSpan`, then a Redo through `placeShots`, onto a paragraph with no words) failed first, then passed. The browser check "copy, cut and paste in the shot card" failed first (`Ctrl+C in the shot card does not copy the script`), then passed; the run is 40/40 at 1280 and 390 px (`docs/agents/evidence/tools-470-browser.txt`).
- Review round 1: with the focus left on the page after the shot card closes, Ctrl+C copied nothing; the page itself now counts like the script. A browser check (Ctrl+C after the card closes) failed first, then passed; the Redo half of the `broll-move.test.mjs` test now also checks that nothing is written. The browser run is 40/40. Round 1 also kept the shots at the join when the first key typed over whole paragraphs had no letters (a quote mark, a bracket, a space); round 2 took that back (below).
- Review round 2 (GPT second look): kept at a join with no words, a shot keeps the Over of words now gone; no word typed next matches it, so a later save of the list took the shot off the script. Composed text over a span is deleted first (`applySpan("")`), so it is the same case. Now, as for Delete, those shots go to the next paragraph with words, show "Moved here", and their Over quotes that paragraph. A `span.test.mjs` test (a first key with no letters sends the shots on) failed on the round 1 code, then passed; a `broll-move.test.mjs` test (the shot keeps the next paragraph through more typing and a later save) guards it. Not done: keeping the shots beside words still being typed would need a placement that waits for those words (a new state across later edits); the shots are never lost, show "Moved here" and one Undo puts them back.
- Review round 3: no defects. The `broll-move.test.mjs` test now takes its target from `Span.followShots` after a real `replaceSpan`, not one it picks itself. Not done: after the shot card closes with the focus left on the page, Delete, Backspace and typing do nothing to the span (their keys go to the script only); that is rare, loses nothing, and a click ends the span.

## Tests first

- `tests/span.test.mjs` (11 tests at first) failed first with the module missing, then passed.
- `scripts/smoke-select-across.mjs` failed first on 629da92 (`a span over three paragraphs is drawn: {"on":false,...}`), then passed 12/12 at 1280 and 390 px: `docs/agents/evidence/tools-470-browser.txt`. One check in it pointed at the wrong element (a shot frame sits beside its block, in the line, not inside it) and was corrected before the green run.
- Round 1: two `span.test.mjs` tests (folded notes, shared edits) and two `broll-move.test.mjs` tests (Undo and Redo while saves wait; Undo after another list was opened) failed first, then passed. Three browser checks (from the title, a picture paste, composed text) failed on the code before the fixes, then all passed 18/18 at 1280 and 390 px.
- Review round 1: three `span.test.mjs` tests (the gap past a paragraph, marks only in a paragraph, shots after Enter) and four browser checks (the gap below, a spelling fix, a cancelled composition, Ctrl keys) failed first, then passed; the browser run is 28/28 at 1280 and 390 px.
- Review round 2: two `broll-move.test.mjs` tests (a moved shot's paragraph changed while its save waits; Undo and Redo with a repeated paragraph) and one `span.test.mjs` case (Enter or a paste over a span to the very end) failed first, then passed. A browser check for text after a finished composition failed with that line turned off, then passed; a check that a drag held near the window's end scrolls on and stops on release guards what already worked. The browser run is 30/30 at 1280 and 390 px.
- Review round 3: two `broll-move.test.mjs` tests (a shot moved on its own after a span edit, then the span edit undone; a shot changed by the agent while the span edit saves, then undone) and one `span.test.mjs` test (a paragraph selected from its start into a section title) failed first, then passed. The first version of the `span.test.mjs` test cut the number off the next section title, which makes that part unspoken; it was corrected to a title that keeps its number. The browser run is still 30/30.
- Review round 4: three `broll-move.test.mjs` tests (the next span edit after a failed save; a Redo that takes out the paragraph a shot was changed onto; no "Moved here" on a shot Redo leaves alone) and one `span.test.mjs` case (a last paragraph ending in bold) failed first, then passed; a fourth `broll-move.test.mjs` test (the agent's move after a failed save still wins) guards what already worked. A browser check (the agent's answer to a block the span covers ends the span) failed first, then passed. The browser run is 32/32 at 1280 and 390 px.

## Done

Done when 1: met — a mouse drag from the first paragraph into the third draws one selection over three paragraphs (browser check, 1280 and 390 px); across a section title too; `spanOf` covers any two points in the script.

Done when 2: met — copy gives the words with blank lines between; Delete joins the ends and the shot on the removed paragraph moves to the joined one with "Moved here"; typing replaces the selection; one Undo restores words, shots and the selection.

Done when 3: met — Lex said go on 2026-11-26: "you can publish them directly now" (script editor, Prompter and Video Review, production included).

## TOOLS-478 (shared scripts, 2026-12-19)

- The room now records an edit across paragraphs as one step per person (`public/together/room.js`, `public/together/ops.js`), so a delete, a cut, Enter, a paste or typing over a selection across paragraphs is one Undo for the one who made it. The others' Undo leaves it alone. Words others typed around the edit stay.
- `spanWaits` replaces `spanShared`: the selection is off only between Share and the room's start, for the host and for nobody else.
- The tab that made the edit keeps the shots' old places on its step (`together.lastStep().shots`), and its Undo puts the shots back too.
- Limits: a room has no Redo. An ask that the edit closed does not come back on Undo. Composed text (an accent, Chinese) that ends more than 1.5 s after it replaced the selection is a second step. After a guest's edit and Undo the host still sees "Check" on the shot, as after any change by someone else to the words under a shot.
- Proof: `tests/room.test.mjs` (the new cases failed first) and step 19 of `scripts/smoke-select-across.mjs`, host and guest, at 1280 and 390 px (`docs/agents/evidence/tools-478-browser.txt`).
