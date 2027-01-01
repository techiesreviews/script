# State machines

Every part of this app that moves through a fixed set of states: what the states are, what must always hold, and which moves exist. The Code column names the file and the function that makes the move.

An **explicit** machine is defined in one place in the code. An **implicit** one is spread over flags, timers or files, so nothing in the code stops a wrong move.

Keep this file up to date: a change that adds, removes or guards a move also changes its table here, and names the test that covers it.

## Overview

12 machines: 5 explicit, 7 implicit.

| Machine | Type | Risk | What it does |
| --- | --- | --- | --- |
| Saving a script | implicit | high | Follows one open script from typed words to words safely on disk, including a file that changed elsewhere, a refused permission and a save asked for while another runs. |
| Unsaved-words draft (Restore or Discard) | explicit | high | Keeps words that are not in the file yet, and offers them back when the script is opened again. |
| Opening scripts | implicit | medium | Makes sure that of several scripts asked for, the last one ends up open. |
| Scripts kept aside while the agent works | implicit | medium | Remembers a script you left while your agent was still answering in it, so the answer lands in the right script. |
| Agent asks and suggestion marks | implicit | medium | Follows one request to the agent: waiting, taken, answered, put into the text with a mark, then kept or undone. |
| B-roll list | implicit | medium | Loads, shows and saves the list of extra shots that belongs to a script. |
| Scripts saved in the browser | explicit | medium | Names, renames and deletes scripts kept in the browser, with a lock so two tabs do not write one file at once. |
| Shared script room | explicit | medium | Keeps one script in step between a host and guests, also after a dropped connection. |
| Agent link (page side) | implicit | low | Shows whether your AI agent can reach this page. |
| Undo history across text and B-roll | implicit | low | Lets Undo step back through text and B-roll moves in the right order. |
| Relay pairing (server side) | explicit | low | The server's record of which page and which agent belong together. |
| Agent asks to open another script | explicit | low | Decides whether a script the agent wants to open may replace yours, or must wait for your click. |

## Saving a script

Follows one open script from typed words to words safely on disk, including a file that changed elsewhere, a refused permission and a save asked for while another runs.

Type: implicit. Risk: high. Tests: tests/saving.test.mjs and tests/save-queue.test.mjs; the new Studio script and the changed-on-disk question in tests/drafts.test.mjs; `scripts/smoke-saving.mjs` in a real browser.

**Kept in**

- `public/app.js` - handle
- `public/app.js` - savedText
- `public/app.js` - saving
- `public/app.js` - autoSaving
- `public/app.js` - saveError
- `public/app.js` - needsPermission
- `public/app.js` - conflict
- `public/app.js` - gone
- `public/saving.js` - queue
- `public/saving.js` - timer
- `public/saving.js` - opened
- `public/saving.js` - idleWaits, directLeft
- `public/app.js` - prompterMissed

**States**

| State | Meaning |
| --- | --- |
| no file | handle is null: the script lives only in the tab and its draft |
| saved | handle set, text equals savedText, saving false |
| dirty | text differs from savedText. The editor saves after 1.5 seconds unless there is a conflict or a "/" command is in progress. This needs a file except for a new blank waiting for its first edit. |
| saving | saving true, queue.waiting empty |
| saving with one waiting | saving true and queue.waiting set |
| not saved | saveError holds a reason |
| saved, prompter file missed | the script's key is in prompterMissed: the script is saved, its prompter file may hold older words. "Not saved" shows. Kept in this browser, so it outlives a reload |
| needs permission | needsPermission true: auto-save may not ask |
| changed on disk | conflict true: auto-save is off until the person chooses |
| file gone | gone true: the file was renamed or deleted elsewhere; its words are on screen and in the draft |

**Must always hold**

- Saves of the open script run one at a time. A script in the background is written straight to its own file, beside a save of the open one or after it.
- Saves into a script in the browser run one at a time across tabs, under a lock on its name. Saves into a file on the computer do too, under a lock on the file's plain name, which every tab knows also when a file's id can't be looked up (a Studio file's lock is on its video), taken after the browser's question about permission. Two files of one name wait for each other. Other programs know no such lock: the check for other words before each write guards against them.
- No lock blocks saving for good: a save that waits 10 seconds for one lock (a script in the browser has two) or a B-roll change that does stops with "Not saved", keeps the words and tries again at the next save. Files on the computer require an exclusive Web Lock. Studio uses its version check even without Web Locks. Browser storage still orders work within the tab.
- A file that is gone is never made again by itself.
- Words typed after a save began are still dirty after it ends.
- While conflict is true nothing overwrites the file without a choice.
- Words that cannot be written are kept as a draft that is offered again (next section).
- The changed-on-disk question stays until it is answered: another line keeps its buttons, or shows it again when that line ends. It goes after a good save, and with its script.
- A Studio video without a script is not "changed" while its file was never seen and is still missing: the save makes it, and the helper refuses that when someone else just did. A file that was there and is gone is a change, never made again by itself. One that appeared with exactly the starter text holds nothing to lose: the save goes through with the version just read, and is refused when a word was added since.
- A save into a Studio file always names the last version that was really read. When the read after a refusal fails, "Save mine" is refused too and the question comes again.
- Every save of a Studio script, also one in the background after an agent's answer, takes its cues along with its words, so the prompter file gets the same words. A prompter file someone else wrote or changed stays theirs, and that is no failure. One that can't be written is said: "Not saved" on the open script, one line with "Open it" for one the person left. This browser remembers it until the file is written, also after a reload. The next save tries again, and so does opening the script, once and by itself, with the words its own file holds. One prompter file is written by one save at a time, in the order asked for, so the newest cues are written last. When the file could not be read as the script opened, the words it should hold are remembered as the editor's own, so a later save can still tell; a write whose answer got lost counts as the editor's own too, also after a reload.
- When a save ends, every request that came in meanwhile still runs for its own script, also after a first save into the browser.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| saved | typing | dirty | none | `public/saving.js` schedule |
| dirty | 1.5 seconds pass, the page hides or a script is left | saving | handle set, no conflict, still dirty | `public/saving.js` schedule, flush |
| saving | another save is asked for | saving with one waiting | same script | `public/saving.js` save |
| saving | write done | saved | text unchanged meanwhile | `public/saving.js` save |
| saving | file holds other words | changed on disk | not forced; looked at in the same step as the write, for all tabs | `public/saving.js` save; "a file on the computer saved in both at once keeps the first tab's words…" |
| saved (new Studio script) | first save | saving | the file was never seen and is still missing | `public/saving.js` diskConflict, `public/studio-helper.js` getFile |
| changed on disk | Save mine, but the file was not read since the refusal | changed on disk | the helper refuses the old version | `public/studio-helper.js` writeHandle |
| changed on disk | another line shows, or ends | changed on disk | the question or its buttons are on screen | `public/app.js` quietLine, hideBanner, askConflict |
| changed on disk | Save mine | saving | none | `public/saving.js` saveMine |
| changed on disk | Open that version | saved | own words go to a draft first | `public/app.js` reloadFromDisk |
| saving | write fails | not saved | none | `public/saving.js` save |
| saving | the browser can’t lock the file on the computer | not saved | leave the file alone. Keep each tab’s edits in its own draft. | `public/saving.js` withDiskLock, writeLeft and save, `public/app.js` persistDraft |
| saving | another tab keeps the script's lock for 10 seconds | not saved | none | `public/saving.js` alone; "neither a tab whose write hangs nor one waiting for permission blocks the other for good", "a tab suspended halfway a save or a delete…" |
| saving | the file is not there | file gone | none | `public/saving.js` failed; "a script whose file is gone keeps its words…" |
| file gone | Save a copy | saving | a browser script goes into the browser under another name, a file where the person picks | `public/saving.js` saveCopy; "a script whose file is gone keeps its words…" |
| file gone | the next save finds the file again | saved, or changed on disk | its words are compared first | `public/saving.js` save |
| file gone | another script opens | file gone | there are unsaved words: the line asks for a copy first | `public/app.js` wordsKept; "a script whose file is gone offers a copy…" |
| dirty | auto-save without permission | needs permission | auto only | `public/saving.js` save |
| needs permission | Allow | saving | browser says yes | `public/saving.js` allow |
| saving | first edit fails after file creation | not saved | Keep the words on screen and leave the uncertain file visible. Stop automatic retries. Offer Save as a file on a refused switch. A manual save can try a free name. | `public/saving.js` create, canAutoSave, saveInBrowser |
| no file | Save as | saving | no save runs: Export's "Markdown file" says "Saving…" meanwhile, and a click leaves the menu open | `public/saving.js` saveAs, `public/app.js` renderSaveState |
| no file | Save as a file downloads a new script | downloaded | Allow switching once the draft holds any asks and B-roll details. Later word edits need a new save. | `public/saving.js` saveAs, `public/app.js` isDirty, draftNow, wordsKept |
| no file | first edit of a new blank | saving | When the browser supports saving but recovery failed its check, create the file on the first auto-save or flush. An ask or a B-roll link counts as an edit. Wait for this save before switching scripts, even through Undo. Keep the private draft and B-roll link until the file can keep the latest asks, flags and any newer words. If saving fails, keep the script open and offer Save as a file when switching. A browser that blocks the scripts folder opens an ordinary unsaved script. | `public/saving.js` canAutoSave, saveInBrowser. See "a deferred New script" in tests/saving.test.mjs. |
| no file | first save into the browser | saving | a name another tab just took: the next free one | `public/saving.js` saveInBrowser, underFreeName; "a first save whose name another tab just took…" |
| saved (Studio script) | its prompter file could not be read or written | saved, prompter file missed | the file is the editor's own | `public/studio-helper.js` syncRole, `public/app.js` prompterSaved; "a prompter file that could not be read on opening…", "a prompter file written while the answer got lost…" (two tests), "a prompter file that can't be written shows…" |
| saved, prompter file missed | the next save writes it | saved | the file is the editor's own | the same |
| saved, prompter file missed | the script opens again, also after a reload | saved, or still missed | no save on its way; the file is the editor's own | `public/app.js` retryPrompter, `public/studio-helper.js` savePrompter; "a prompter file missed before a reload says Not saved again…", "a prompter file missed before a reload and changed by hand…", "a save made while a missed prompter file is written again…" |

## Unsaved-words draft (Restore or Discard)

Keeps words that are not in the file yet, and offers them back when the script is opened again. Each tab keeps a copy of its own (`public/drafts.js`, TOOLS-654).

Type: explicit. Risk: high. Tests: `tests/drafts.test.mjs` runs the editor's own steps in tabs that share one storage; `tests/script-keys.test.mjs` covers the hand-over of old keys; `scripts/smoke-saving.mjs` (`runDraft`, `runTwoTabs`, `runStudioVideo`) covers a reload, a crashed tab and a Studio video in a real browser.

**Kept in**

- local storage `tabDraft:<tab>:<script key>` - the copy a tab writes: `{ text, at, asks, broll? }`, `text` null when the file holds the words. `<tab>` is new at every page load; the tab holds a Web Lock on it while it lives
- local storage `tabDraft:<tab>-<n>:<script key>` - other words of the same tab and script, set aside: the tab goes on writing at a new number, so setting aside writes nothing and a full storage can't stop it
- local storage `draft:<script key>` - the one copy per script that versions before TOOLS-654 kept: still read, offered and moved, never written with new words
- `public/drafts.js` - `taken`: copies this tab took over, waiting to go
- `public/drafts.js` - `refused`: words discarded here that an open tab still has
- `public/drafts.js` - `places`, `writers`: where this tab writes for a script, and the file handle whose words are there
- `public/drafts.js` - `settled`, `dropped`: the step of a script's last keep and of a discard. Each save carries the step it was asked for at (`since`)
- `public/app.js` - `state.pendingDraft`: the copy on offer

**States of one copy**

| State | Meaning |
| --- | --- |
| none | nothing stored |
| words kept | `text` holds words that were not in the file |
| asks only | `text` is null: open asks, marks or "Check" flags |
| offered | `pendingDraft` is this copy: the script is locked until the person chooses |
| set aside | words of this tab at a numbered place, offered like the others; for another tab it is an open tab's copy until this one closes |
| on screen only | the storage refused the words: they are in no copy |
| taken over | another tab goes on with it; it goes once that tab has kept its own and the copy's tab is closed |

**Must always hold**

- Words that differ from the opened file are always offered when the script is read from its file, however old the copy is and whichever tab kept it. The time is only for the label and the order.
- A copy is never put back by itself.
- A tab writes only its own copy. It deletes another tab's copy only when that tab is closed and the copy has not changed since it was read. Where it can't be told whether a tab is closed, the copy stays.
- A copy goes only when its words are in the file or in the copy of the tab that took it over, when the person discards it, or when its script is deleted or its file is written over with Save as.
- A tab never writes over words of its own that were not offered yet: they are set aside first.
- A script makes way for another one only when its words are in its file or in storage. Otherwise it stays open and the line on screen says so. The check runs at the moment of replacing, after every wait.
- Words on offer that are in no copy are offered before any stored copy, however new that one is.
- A browser script takes a new name only when every copy that goes along fits under it. Otherwise it keeps its name until a later save.
- A save asked for before a discard of its words neither writes them nor keeps them again. A write the disk is already busy with can't be called back.
- Discard is final for a closed tab's words. Words of a tab that is still open stay that tab's; the tab that discarded them does not offer them again while it lives.
- Every draft goes by the script's own key (`keyFor`), also for a Studio video in the background.

**Moves** (the tests named are in `tests/drafts.test.mjs`)

| From | Event | To | Guard | Code | Test |
| --- | --- | --- | --- | --- | --- |
| none | typing pauses, page hides, script left or save done while dirty | words kept | no pending choice, not a guest | `public/app.js` persistDraft | "a tab that saves or hides never deletes or replaces another tab's unsaved words" |
| none | a late answer in a background script | words kept | not the key of the open script | `public/app.js` persistKept | "a late answer in a Studio script kept aside…", "a late answer never replaces the copy of the same video…" |
| none or words kept | a save of a script left behind fails | words kept | not discarded, and no newer words kept, since the save was asked for | `public/drafts.js` failed | "words discarded while their save still ran…", "a running save that fails after Discard…", "an older save that fails never takes the place of newer words…" |
| words kept | the same, while the script is open again under another handle | words kept, beside the open one's copy | this tab does not hold them already | `public/drafts.js` failed | "a late answer that can't be written keeps the typed words of the same video…", "a late answer kept beside the same video opened again keeps the open asks…" |
| words kept | another handle of the same script has words to keep | set aside | the words differ | `public/drafts.js` keep | "a background script's answer never replaces what was typed…" |
| words kept | Restore of another copy | set aside, offered the next time | the words differ | `public/drafts.js` restore | "Restore of another tab's newer words keeps the words this tab left itself…" |
| on screen only | typed while a new script's file is being made | stays open | the same check, after the file is made; New script's empty file moves to Deleted scripts if possible, an agent's new script waits in the recent scripts | `public/app.js` replaceScript, openScript | "words typed while the browser makes the file of…" |
| offered, but refused by the storage | the same file is read again, and another tab kept newer words | offered, before the newer ones | none | `public/drafts.js` all | "words on offer that the full storage refused stay on offer…" |
| on screen only | close the tab with an unsaved agent note | asks only or still on screen | retry the draft. The file alone cannot hold the note. Warn if the note is still only in memory. | `public/app.js` saveBeforeHide | "closing still warns for an unsaved note after reopening the script and clears on retry" |
| on screen only | another script is asked for | stays open | the storage refuses the words, and one more save fails or waits for a choice | `public/app.js` wordsKept | "a script whose words can be neither saved nor kept stays open…", "with the browser's storage full…", "words on offer that the full storage could not take…" |
| words kept | script read from its file | offered | words differ from the file, not discarded in this tab; newest first | `public/app.js` offerDraft | "a Studio video's unsaved words are offered back…", "a Studio video left with unsaved words…", "words kept by an older version of the editor…" |
| words kept | Open that version | offered | the words on screen are handed over, also when storage is full | `public/app.js` loadText | "'Open that version' offers your own words of a Studio video" |
| words kept or asks only | script read, and its file holds the words | taken over | none | `public/app.js` adoptCopies | "open asks of a closed tab come back once…" |
| words kept | script left, and its save lands | asks only, or none | the same words | `public/drafts.js` wrote | "words that reached their file after the script was left…" |
| offered | Restore | taken over (this tab's own copy: words kept) | none | `public/app.js` restoreDraft | "a Studio video's unsaved words are offered back…" |
| offered | Discard, its tab is closed | none | its open asks come along; the next differing copy is then offered | `public/app.js` discardDraft | "Discard is final for the words of a closed tab…" |
| offered | Discard, its tab is open or can't be asked | words kept | not offered again in this tab | `public/drafts.js` discard | "Discard in one tab leaves the words of a tab that is still open…", "a copy that can't be told to be from a closed tab…" |
| offered | page hides, or another script opens | words kept | no choice was made | `public/app.js` persistDraft | "a Studio video's unsaved words are offered back…" |
| words kept | this tab's script is clean at the next hide or save | none | own copy only | `public/drafts.js` keep | "a tab that saves or hides never deletes…" |
| taken over | this tab keeps its own copy | none | its tab is closed and it did not change | `public/drafts.js` keep | "open asks of a closed tab come back once…" |
| words kept | script renamed, or moved out of the browser | words kept, under the new key | own copy and closed tabs' copies | `public/drafts.js` move | "a renamed script takes the copies of closed tabs along…" |
| words kept | the title changes and the storage has no room | words kept, the script keeps its name | none | `public/drafts.js` ready, `public/app.js` followTitle | "a title that changes while the browser's storage is full…", "a rename the browser refuses…" |
| set aside | script renamed | set aside, under the new key | this tab goes on writing at its own number | `public/drafts.js` move | "words set aside go along when the script takes its title's name…" |

### Reading copies without changing them

The separate Unsaved changes page uses `public/unsaved-store.js`, `public/unsaved.js` and `public/unsaved-page.js`. It never calls Restore, Discard or Save. These transitions affect only that page. Tests live in `tests/unsaved.test.mjs` and `tests/unsaved-page.test.mjs`.

| From | Action | To | Check |
| --- | --- | --- | --- |
| Any | Open or Refresh | List or read error | Read both stores again. A failed scan cannot produce an empty list. Show the counts of unreadable, unsupported and busy copies separately. One damaged record never hides the others. |
| List | Choose a copy | Preview or refresh needed | Recheck every revision in its group. Check older copies together because edits can erase the link between them. Never choose by name, time or list position. |
| Preview | Download | Preview or refresh needed | Repeat the check. One download never cancels another. Offer Markdown only for complete text that can be encoded exactly. JSON holds the selected data only. |
| Preview | All copies | List | Forget the selection and cancel pending downloads. No other version changes. |

## Opening scripts

Makes sure that of several scripts asked for, the last one ends up open.

Type: implicit. Risk: medium. Tests: tests/drafts.test.mjs takes every way to open a script against every other one ("asked for last, on screen: …", the list `WAYS`), and checks what they share after each pair: the recent list, the scripts kept aside and their marks, the prompter warnings and the Studio's video; tests/suite-video-folder.test.mjs covers quick Studio picks; `scripts/smoke-saving.mjs` (`runAskedLast`) and `scripts/smoke-several-scripts.mjs` (`runStudioReturn`) in a real browser.

**Kept in**

- `public/app.js` - askedSeq, numbers (takeNumber, isNewest), making
- `public/app.js` - opens
- `public/app.js` - deleting

**States**

| State | Meaning |
| --- | --- |
| idle | nothing asked for is still on its way |
| looked up | the agent's open_script has its number, but its script is not found yet |
| opening | the script asked for last is being read or made; its number equals askedSeq |
| overtaken | something was asked for since: its number is lower than askedSeq |
| open | state.doc and state.handle belong together |
| being deleted | handle is in deleting |

**Must always hold**

- Every way to open a script takes its number when the person or their agent asks, before anything is waited for, and compares it right before it replaces the open script. The newest one wins, in whatever order they are ready and also when the older one fails. A file picked in the file picker is asked for once it is picked.
- The agent's whole text (set_script) counts as asked for, and so does staying: a click on the open script, on its Studio video, or on New script in a new script still as it came.
- The agent's open_script gets its number when the agent asks, so its requests keep their order however slow a lookup is. It claims its turn once it is sure that it opens a script, and only when nothing newer has. A wrong name, or one that needs the person's OK, overtakes nothing; Open on that question is asked for at the click. While that question is on screen, a request asked after it showed is refused, and so is an older one found late; one the agent made after it, before it showed, takes its place.
- What nobody asked for, the Studio's video as the page connects, has number 0: it opens only when nothing was asked for and no script is open.
- Nobody waits for an overtaken open, and it ends without a word. A new script made from a link or by the agent is kept in the recent scripts; an empty new script moves to Deleted scripts if possible.
- Reading a script takes at most 10 seconds; then it could not be opened. The editor's own save of a script kept aside is waited for as long as it takes.
- A script being deleted never opens.
- New script makes one script at a time: a second click while it is made does nothing.
- A Studio video opens through openHandle like every other script, so a script has one copy in the page.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| idle, opening or open | a file, recent script, Reopen, "Open that version" or a Studio pick | opening | none | `public/app.js` openFile, openField, openRecent, reopen, reloadFromDisk, `public/studio-helper.js` onVideoSelect |
| idle, opening or open | the demo, New script, a script link or the agent's new script | opening | no new script is being made (New script); a name another tab just took: the next free one | `public/app.js` openSample, newScript, openScript; "a double click on New script…", "New script takes the next free name…" |
| idle, opening or open | the agent's open_script | looked up | no question of the agent's is on screen | `public/app.js` openScript |
| looked up | the script is found and may be read | opening | nothing newer claimed its turn | `public/app.js` openScript; "the agent's open_script requests keep the order they were asked in…", "an open_script that opens nothing leaves the script the person asked for alone" |
| idle | the Studio connects | opening | no script is open | `public/studio-helper.js` onHelperReady |
| opening | the script is ready | open | still the newest, looked at again after the open script's words are safe; not deleted meanwhile | `public/app.js` openHandle, replaceScript, openScript; "asked for last, on screen: …" |
| opening | something else is asked for | overtaken | none | `public/app.js` takeNumber; "asked for twice, by two ways…", "staying is asking too…" |
| overtaken | the script is ready, or can't be read | idle | none | `public/app.js` openHandle; "Reopen keeps offering a script that was only overtaken…", "Reopen keeps offering a script when another one was opened during its second look…" |
| opening | the script can't be read, or not within 10 seconds | idle, or the script that was open | a quiet line | `public/app.js` inTime, openProblem; "a read that never ends blocks no later script…", "Reopen keeps offering a script whose file is only slow…" |

## Scripts kept aside while the agent works

Remembers a script you left while your agent was still answering in it, so the answer lands in the right script.

Type: implicit. Risk: medium. Tests: tests/aside.test.mjs covers leaving, answering and opening again.

**Kept in**

- `public/app.js` - asides, places
- `public/aside.js` - status(): working, done or empty

**States**

| State | Meaning |
| --- | --- |
| not kept | no entry in asides |
| working | an ask in it is waiting or taken |
| done | an answer landed and was not seen |
| opening | kept.opening while it is opened again: it takes no answer. A newer open of it takes over. From the moment anything else is asked for it is kept aside as before, and takes answers |
| deleting | the browser script is on the deletion list. New replies must wait. Delete stops if an earlier reply or note cannot be saved. |

**Must always hold**

- An answer lands in the newest copy of the words. A script is open or kept aside, never both, also when it is a Studio video.
- The mark kept.opening holds the number of the open, and counts only while that is the newest (isOpening); "a script kept aside takes its agent's answer from the moment another script is asked for".
- An answer in a Studio video goes into its prompter file too, with the script.
- One in the browser is held against the other tabs' deletes and renames, as the open script is.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| not kept | script left with open asks | working | none | `public/app.js` leaveScript |
| working | agent answers | done | text still fits and Delete has not started on this browser script | `public/app.js` answerKept |
| done | hide or close the tab | done | try the draft immediately, even behind a pending save. Ask the browser to warn before closing if the words have no copy or a note could not be kept. Retry on the next hide or close. | `public/app.js` saveBeforeHide, `public/drafts.js` keep. See "closing with full storage" and the note tests in tests/drafts.test.mjs. |
| working or done | Delete starts | deleting | refuse new replies before changing the words. Wait for accepted replies to reach the file or draft before releasing the name. | `public/app.js` deleteBrowserScript and answerKept |
| deleting | Delete fails or is refused | working or done | keep the script and its asks. If a reply could not be saved, explain why Delete stopped. If saving it changed the confirmed file, refresh the row and ask for a new confirmation. | `public/app.js` deleteBrowserScript and renderScriptList. See "a reply saved during Delete" and "Delete says why" in tests/drafts.test.mjs. |
| deleting | file moved to Deleted scripts | not kept | the backup holds the file and its drafts | `public/app.js` deleteBrowserScript |
| working or done | opened again, also from the Studio picker | not kept | through openHandle only: its own write ends first, then it opens from memory, or from its file when that holds other words | `public/app.js` openHandle; "a script kept aside still opens when the save made as it was left takes longer…", "a video picked again in the Studio picker opens the one copy…", "a video picked again whose script changed elsewhere…", "a new Studio script left before its first save…" |
| done | its file is gone when the answer is written | done | one line says so, with "Open it" | `public/app.js` leftGone; "a browser script left while its agent works stays held…" |
| done | opened again, its file gone | not kept | it opens from memory as "file gone" | `public/app.js` openHandle |

## Agent asks and suggestion marks

Follows one request to the agent: waiting, taken, answered, put into the text with a mark, then kept or undone.

Type: implicit. Risk: medium. Tests: tests/changes.test.mjs, tests/review-fixes.test.mjs and tests/bold-links.test.mjs cover most moves.

**Kept in**

- `public/app.js` - asks[].status and asks[].change
- `public/doc.js` - OPEN_STATUSES
- `public/app.js` - RETAKE_AFTER_MS

**States**

| State | Meaning |
| --- | --- |
| waiting | status waiting |
| taken | status taken, offered again after 2 minutes |
| answered | status answered: needs Keep or Undo |
| kept with mark | status kept and change present |
| kept | status kept, no change |
| undone | status undone |
| cancelled | status cancelled: its text is gone |

**Must always hold**

- An ask is answered once.
- Undo puts back exactly the words that were there.
- A mark ends after 60 minutes, never by losing its Undo silently on a change of place.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| waiting | agent takes it | taken | none | `public/app.js` takeAsk |
| waiting | text of the ask removed | cancelled | none | `public/app.js` reanchorBlock |
| taken | answer that waits for a choice | answered | none | `public/app.js` receiveAnswer |
| taken | answer that goes straight in | kept with mark | text still fits | `public/app.js` landAnswer |
| answered | Keep | kept | none | `public/app.js` keepAnswer |
| answered | Undo | undone | none | `public/app.js` undoAnswer |
| kept with mark | Undo | undone | words still match | `public/app.js` undoChange |
| kept with mark | 60 minutes pass | kept | none | `public/changes.js` endExpired |

## B-roll list

Loads, shows and saves the list of extra shots that belongs to a script.

Type: implicit. Risk: medium. Tests: tests/broll-app.test.mjs, broll-move.test.mjs and broll-history.test.mjs.

**Kept in**

- `public/broll-app.js` - status, token, link, text
- `public/broll-app.js` - brollWrites
- `public/app.js` - brollPre (stand-in before the part loads)

**States**

| State | Meaning |
| --- | --- |
| none | status none |
| loading | status loading |
| needs permission | status permission |
| error | status error |
| ready | status ok |
| writing | a job in brollWrites |

**Must always hold**

- A save changes only the shot it is about.
- Reading the list again, the change and the write are one step for all tabs, under a lock: on the script's key for a list kept in the browser, on the file's plain name for a list in a file. Pictures are made lighter before the lock.
- A shot that was changed or removed elsewhere is never written over, nor another shot that has its id by now: nothing is written, the list shows as it is now, and the card or one line says so. A change of its words looks at its words, a kept sketch at its words and sketch, a removal or an agent's change at its words, place and sketch.
- A step that can't get the locks of the lists it is about changes nothing. Locks on two lists are always taken in one order. The link and the list kept with it are written together, or neither is.
- A script's file and its B-roll list take a new name or key in one step, under the locks of both, in this order: the new name gets a copy of the link and list, the script goes by the new name, the old name lets go. A stop halfway leaves the list under both names, so a script always has its list.
- A rename waits one second for each lock, else the script keeps its name and its list until the next save. The same when the new name has a list. "Save as" and "Save a copy" wait 10 seconds for each, else they say "Not saved" and the script stays where it was; the picked file then holds a copy of its words.
- A list of another script is never written over: "Save as" over a file that has one keeps it as a script in the browser (a download where the browser keeps no scripts), and one line says so. A list in a file of its own stays that file.
- Unlink and Change are one step on the link and the list, only while they are what this tab shows. Else nothing changes, one line in the Storyboard says "Not saved", and a list that was changed shows as it is now.
- The hand-over of old keys never clears a list that changed since it was copied, nor one that a file has another version of: the name keeps it.
- A list that another tab replaced, unlinked or saved as a file is not written in the browser again.
- A late read never replaces the list of a script opened since.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| none | script opened | loading | none | `public/broll-app.js` loadBroll |
| loading | read done | ready | same token | `public/broll-app.js` readBroll |
| ready | link another list | loading | the stored link and list are what this tab shows | `public/broll-app.js` swapList; "Unlink and Change replace the link and the list in one step…" |
| ready | unlink | none | the same | `public/broll-app.js` swapList, unlinkBroll; "Unlink works once the changed list shows, and pressed twice it is done once" |
| ready | shot changed | writing | writes go one at a time in this tab | `public/broll-app.js` brollWrites |
| writing | list written | ready | read again and written alone among the tabs | `public/broll-app.js` writeList; "a shot added in one tab stays when the other tab adds or changes one…" |
| writing | the shot was changed or removed elsewhere (what counts: see above) | ready | none; a second press in the card is the person's choice | `public/broll-app.js` checkShots, showElsewhere; "a change never lands on a shot that was changed, removed or replaced…", "a kept sketch leaves the other tab's shots alone…", "a shot moved, or given a sketch, in the other tab is not removed without a word" |
| writing | the stored link is another list by now | ready | none | `public/broll-app.js` sameList; "a list replaced or unlinked in the other tab is not written again…" |
| none | first shot, but another tab made a list meanwhile | ready | that list opens and the shot goes into it | `public/broll-app.js` startList; "the first shot in both tabs makes one list…" |
| ready | script renamed | ready | a list write runs wholly before or after it | `public/app.js` moveKeys; "a rename never crosses a write…", "a rename or an unlink that stops at any wait leaves every shot with its script" |
| ready | a rename, link or unlink waited too long for the lock | ready | nothing changes | `public/app.js` listsHeld; "a rename that can't get the lists' locks in time changes nothing…" |
| ready | Save as over a file with a list of its own | ready | that list is kept as a script | `public/app.js` moveKeys; "a script saved over a file with a B-roll list of its own keeps that list as a script…" |
| ready | Delete or automatic cleanup | held with the script | the recovery record has the list. Leave the old keys alone if a new script has the name or another script shares it. | `public/deleted-scripts.js` hold, "a replacement and its own metadata survive deletion cleanup and restore" |

## Scripts saved in the browser

Names, renames and deletes scripts kept in the browser, with a lock so two tabs do not write one file at once.

Type: explicit. Risk: medium. Tests for creation, renaming, discard and locks are in `tests/saving.test.mjs`. Deletion and recovery use `tests/browser-delete.test.mjs`, `tests/deleted-scripts.test.mjs` and `tests/recovery-menu.test.mjs`.

**Kept in**

- `public/saving.js` - createLeftCopies
- `public/saving.js` - unused lock
- `public/deleted-scripts.js` - hold, restore and expire

**States**

| State | Meaning |
| --- | --- |
| free | no file with this name |
| in use | a tab holds the name's lock: the script is open there, or kept aside |
| closed | file present, no tab holds it |
| left behind | listed for clean-up |
| held | the file is in Deleted scripts under its own id |
| restoring | the original remains available while the editor copies the file and its details |
| restored | the verified copy is a closed browser script and the original is hidden until expiry |

**Must always hold**

- A clean-up never removes a script another tab has open or kept aside for its agent. Neither does a delete.
- A script another tab has open or kept aside keeps its name.
- This holds between tabs that share Web Locks. Without them, or when a file goes some other way, the words stay in the tab that has them and it offers a copy.
- A tab never waits for its own lock on a name: the locks are looked at (`elsewhere`), not asked for.
- A new or renamed script never lands on a name that is taken.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| free | New script | free | If the browser can’t lock, write, move or record a test file outside the scripts folder, open the blank without creating a file. Still check the name for drafts and B-roll. Give each unsaved blank its own private key until the first save, even for two tabs with the same title. | `public/app.js` makeScript and `public/deleted-scripts.js` checkBlank. See "New script never creates" in tests/deleted-scripts.test.mjs. |
| free | create | in use | name not taken | `public/saving.js` create |
| in use | title changes | in use | the new name is free, no other tab has the script open and its B-roll list can go along; else the next save tries again | `public/saving.js` rename; "a script keeps its name while another tab has it open…" |
| free | New script creates a file but the first write or close fails | held or closed | Only move the original empty file after checking its handle, time and bytes again. Leave it visible if another tab uses the name, drafts or B-roll appear, or recovery fails. | `public/saving.js` create, prepareRemoval and `public/deleted-scripts.js` hold |
| closed or left behind | untouched blank, failed first save or exported copy | held | no tab holds it. Check the original words, then verify the file again under the lock after saving the recovery record. Leave the original in place on failure. If the file is already gone, keep its drafts and B-roll. They still reserve the name. | `public/saving.js` discard, afterMove, retry and `public/deleted-scripts.js` hold. See "automatic cleanup" in tests/deleted-scripts.test.mjs. |
| in use or closed | exported copy busy or unreadable | left behind | reserve the name and remember the fingerprint. The next listing checks again. Changed copies go back on the list. | `public/saving.js` afterMove, listed. See the two-tab tests in tests/saving.test.mjs. |
| closed | Delete unavailable | closed | the browser cannot lock, move or restore a file safely. Keep the original and explain why. | `public/deleted-scripts.js` hold |
| closed | confirmed Delete | held | pending saves finish, the recovery record is saved and the row, file, time, size and bytes still match under the lock. Move the file by handle. | `public/saving.js` remove and `public/deleted-scripts.js` hold |
| held | browser storage unavailable | held | hide both Deleted scripts buttons only when opening the folder and reading local storage both fail. Otherwise allow a retry. | `public/app.js` refreshDeleted |
| held | recovery code fails to load | held | keep the backup. Opening Deleted scripts again retries the request without reloading the page. | `public/app.js` recovery |
| held | Undo or Restore | restoring | show Restoring… and disable the button during the copy. Mark the original before copying. Use a fresh random suffix even if the old name is free. Require an exclusive browser writer and an empty destination. | `public/deleted-scripts.js` restore |
| restoring | verified copy and saved details | restored | lock the destination again, compare all bytes, save the drafts, history and B-roll that can be read, then record the new name. Leave the rest of the record as it was stored. | `public/deleted-scripts.js` copyToFreeName |
| restoring | interruption or failure | restoring | keep the original visible and suspend expiry. Skip a confirmed empty, unfinished copy in Recents but keep its name reserved. A retry uses a fresh name and leaves partial files alone. | `public/deleted-scripts.js` restore |
| held or restored | expiry | free | lock and check the held id again. Keep it unless 30 trusted days have passed and storage accepts a write. Leave the original name and restored copy alone. | `public/deleted-scripts.js` expire |
| closed | deletion refused | closed | if the list changed, the file cannot be verified or removal fails, keep history, the draft and B-roll | `public/saving.js` prepareRemoval and remove, `public/app.js` deleteBrowserScript |
| in use | deleted from the recent list in another tab | in use | the button says "In use elsewhere" | `public/app.js` deleteBrowserScript; "a browser script another tab has open is not deleted…" |

## Shared script room

Keeps one script in step between a host and guests, also after a dropped connection.

Type: explicit. Risk: medium. Tests: tests/room.test.mjs, worker-room.test.mjs, together-ops.test.mjs and together-adapter.test.mjs are thorough.

**Kept in**

- `public/together/room.js` - status
- `public/together/room.js` - pending
- `public/together/room.js` - resyncing
- `worker/room.js` - stored room meta

**States**

| State | Meaning |
| --- | --- |
| connecting | status connecting |
| live | status live |
| away | status away: reconnecting |
| ended | status ended |
| refused | status refused |
| full | status full |

**Must always hold**

- A guest has at most one batch in flight.
- A lost batch is sent again once, never applied twice.
- An ended room stays ended.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| connecting | connection closes | away | not a final code | `public/together/room.js` connect |
| live | connection closes | away | none | `public/together/room.js` connect |
| live | host stops | ended | none | `public/together/room.js` stop |
| connecting | wrong key | refused | none | `public/together/room.js` connect |
| connecting | 20 guests present | full | none | `public/together/room.js` connect |
| live | version gap | live | asks for a fresh copy | `public/together/room.js` resync |

## Agent link (page side)

Shows whether your AI agent can reach this page.

Type: implicit. Risk: low. Tests: tests/connection-prompt.test.mjs and tests/new-link.test.mjs cover pairing.

**Kept in**

- `public/app.js` - agent { key, offer, ready, ws, state, retry, timer }

**States**

| State | Meaning |
| --- | --- |
| off | no pairing |
| offered | a link from an agent waits for a click |
| waiting | paired, no agent heard yet |
| on | an agent has been heard |
| elsewhere | another tab took the link |

**Must always hold**

- Only the newest tab answers.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| off | Connect or pair link | waiting | none | `public/app.js` `#mcpAction` click |
| off | pair link in a browser that paired before | offered | needs a click | `public/app.js` takePairLink |
| offered | click | waiting | none | `public/app.js` takeOffer |
| waiting | relay reports an agent | on | none | `public/app.js` onRelayMessage |
| on | another tab connects | elsewhere | none | `public/app.js` connectRelay |
| on | Disconnect or pairing over | off | none | `public/app.js` forgetAgent |
| on | connection drops | on | reconnects with growing pauses | `public/app.js` connectRelay |

## Undo history across text and B-roll

Lets Undo step back through text and B-roll moves in the right order.

Type: implicit. Risk: low. Tests: tests/broll-history.test.mjs.

**Kept in**

- `public/app.js` - undo
- `public/app.js` - redo
- `public/app.js` - historyTurn, historyBusy

**States**

| State | Meaning |
| --- | --- |
| idle | historyBusy is 0 |
| stepping | a step that writes the B-roll list runs |

**Must always hold**

- Steps run one at a time and in order.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| idle | Undo or Redo | stepping | none | `public/app.js` queueBrollHistory |
| stepping | step done | idle | none | `public/app.js` queueBrollHistory |

## Relay pairing (server side)

The server's record of which page and which agent belong together.

Type: explicit. Risk: low. Tests: tests/worker-relay.test.mjs covers these moves.

**Kept in**

- `worker/relay.js` - stored meta { tabHash, agentHash, expiresAt, agent }

**States**

| State | Meaning |
| --- | --- |
| none | no meta |
| paired | meta present and not expired |
| ended | meta gone, reason kept |

**Must always hold**

- Only the newest tab receives calls.
- An ended pairing never works again.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| none | first tab connects | paired | none | `worker/relay.js` fetch |
| paired | second tab | paired | older tab closed with 4001 | `worker/relay.js` fetch |
| paired | a tab's socket closes or fails | paired | close that socket and return `no-tab` only for its pending calls and images | `worker/relay.js` webSocketClose and webSocketError |
| paired | Disconnect or expiry | ended | none | `worker/relay.js` end |
| paired | alarm with a tab open | paired | time extended | `worker/relay.js` alarm |

## Agent asks to open another script

Decides whether a script the agent wants to open may replace yours, or must wait for your click.

Type: explicit. Risk: low. Tests: tests/open-blockers.test.mjs.

**Kept in**

- `public/app.js` - openBlockers
- `public/app.js` - openScript

**States**

| State | Meaning |
| --- | --- |
| free | no blocker |
| asking | banner shows and the agent waits |
| done | choice made or given up |

**Must always hold**

- Your unsaved words are never replaced without a click.

**Moves**

| From | Event | To | Guard | Code |
| --- | --- | --- | --- | --- |
| free | agent opens | done | no blockers | `public/app.js` openScript |
| free | agent opens over a blocker | asking | none | `public/app.js` openScript |
| asking | person clicks Open | done | blockers checked again after the browser asks | `public/app.js` openScript |
