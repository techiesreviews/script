# Script editor

The script editor (script.techies.tools) is where a video or livestream script is written, checked with the person's own agent, planned for B-roll and handed to the prompter. This glossary names the ideas behind it; `docs/words.md` stays the list of screen labels and code names, and the two must agree. Hard-to-undo choices are in `docs/adr/`.

## Language

### The script

**Script**:
One video's or livestream's words, kept as a plain Markdown file that belongs to the person.
_Avoid_: document, draft, file (when talking to Lex)

**Title**:
The script's first `#` line, its name; while a script is kept in the browser, its file name follows the title.

**Section**:
A part of the script that starts at a section title; a numbered section title means its words are spoken.
_Avoid_: chapter, segment, block

**Front matter**:
Everything between the title and the first section: planning lines that are never spoken.
_Avoid_: header, intro (the intro is a spoken part)

**Spoken words**:
The words the person says out loud on camera; everything else in the script supports them.
_Avoid_: copy, content, text body

**Note**:
A short bracketed line in the script that is not spoken, such as a silent action.
_Avoid_: reminder, stage direction

**Bold words**:
Words marked to stand out; they show orange and bold, in the prompter's colours.
_Avoid_: highlight, emphasis, cue (in the editor; a cue is a prompter line)

**Link**:
Words with an address that the prompter opens as they are read.

### Where a script lives

**Saves itself**:
Every change goes to the script's file on its own; nobody presses Save.
_Avoid_: auto-save (in screens), Save button

**Browser script**:
A new script kept in the browser until the person moves it to a file on their computer.
_Avoid_: local draft, cache

**Deleted scripts**

Browser scripts you can recover for at least 30 days in the same browser profile on the same site, as long as the browser keeps the site's data. Undo and Restore make a copy with the original title and a separate private filename. Once the editor verifies the copy and saves its details, the original disappears from this list and stays in private storage until cleanup.

**New-script link**:
A link to the editor with a script's words after `#new=`; opening it makes a new browser script with those words and changes no other script.
_Avoid_: import link, share link (that is Share to edit)

**Safety-net copy**:
Words the editor keeps in the browser while a save is pending or has failed, so nothing typed is lost; they come back as Unsaved changes. Each tab keeps its own.
The separate Unsaved changes page lets you inspect one copy at a time. Two copies can have the same title and words but different notes or Check flags. A copy can also hold only those details.
_Avoid_: backup, autosave

**Script's own key**:
The identity a script keeps for its safety-net copy, its B-roll link and list, and its Check flags, so two scripts with the same file name never mix.
_Avoid_: file name (as identity)

**Recent scripts**:
The scripts the person opened before, reached through the file name's menu; one script is open at a time.
_Avoid_: tabs, sidebar, workspace

### Asks and the agent

**Your agent**:
The person's own AI, connected to the editor; it does all the AI work, and the editor never calls an AI itself.
_Avoid_: assistant, bot, copilot, built-in AI

**Ask**:
A request to your agent about selected words or the whole script; it waits until the agent takes it and answers.
_Avoid_: prompt, query, request (in screens)

**Command**:
A ready-made ask, such as Shorter, Simpler or Sound like me.
_Avoid_: preset, action button

**Answer**:
What the agent sends back for an ask: new words, added words, a note beside the text, voice marks or links; for B-roll asks, shots and sketches.
_Avoid_: response, completion

**Marked change**:
The agent's new words, put straight into the script and lightly marked until the person scrolls past them, 60 minutes pass, or someone edits inside them; Undo on the agent's name tag takes them back.
_Avoid_: diff, suggestion, tracked change

**Name tag**:
The name beside a change or a caret that says who made it, the person or the agent.
_Avoid_: badge, chip

**Sounds like me**:
The check of the whole script against the person's voice guide; it marks lines that don't sound like them.
_Avoid_: tone check, style check

**Voice guide**:
A Markdown file that says how the person talks, sent with Sounds like me.
_Avoid_: style guide, persona

**Whole-script job**:
Work the agent does on the entire script (Sounds like me, planning B-roll, sketches); only the host can start one.
_Avoid_: batch, global ask

### B-roll and the storyboard

**A-roll**:
The person on camera saying the spoken words.
_Avoid_: talking head (in docs), main footage

**B-roll**:
What shows on screen over the spoken words.
_Avoid_: overlay, cutaway, insert

**Shot**:
One B-roll item: what to show, the spoken line it plays over, and how to make it (B-roll, screen recording or motion plate).
_Avoid_: clip, scene, asset

**B-roll list**:
The Markdown file of shots that belongs to one script.
_Avoid_: shot list, B-roll file

**Sketch**:
A shot's picture: a line drawing in Lex's style or a picture the agent supplied.
_Avoid_: thumbnail, image (in screens)

**Check**:
The flag on a shot whose spoken words changed after the shot was planned.
_Avoid_: warning, stale

**Storyboard**:
The view of every shot's picture next to its words; the other view is the script.
_Avoid_: board, gallery

### Recording

**Prompter**:
The separate site that scrolls the script while Lex records.
_Avoid_: teleprompter, autocue

**Prompter file**:
The plain spoken words the prompter reads, written by Export.
_Avoid_: export file, prompter script

**Cue**:
One short speaking line in the prompter file or recording notes; not the editor's bold words.
_Avoid_: bold words (as a meaning of cue)

**Camera script**:
The spoken words only, as a plain text file.

**Video folder**:
The folder of one video, where Save to video folder puts the script, prompter file, B-roll list and pictures; it never replaces a prompter file already there.
_Avoid_: project folder (in the editor), output folder

**Take**:
One recording attempt; it belongs to recording, not to the editor.

### Working together

**Share to edit**:
Making a link so others edit the script live with the person whose file it is.
_Avoid_: collaborate, invite

**Host**:
The person whose script it is; their open script is the truth and their file is the only copy.
_Avoid_: owner, admin

**Guest**:
Someone who joined from a Share to edit link; they edit and ask, but cannot save, export, share or start whole-script jobs.
_Avoid_: collaborator, viewer, member

**Caret**:
Where someone is typing; other people's carets, and the agent's, show with their name tags.
_Avoid_: cursor (in docs)

## Relationships

- A **script** has many **sections**; **front matter** comes before the first one.
- A **script** has at most one **B-roll list**; a **B-roll list** has many **shots**, each over one line of **spoken words** and with at most one **sketch**.
- An **ask** belongs to one **script** and gets at most one **answer**; an answer of new or added words goes straight in as a **marked change**, unless the asked words changed first and it is refused.
- In **Share to edit**, one **host** and up to 20 **guests** edit one **script**; the agent's work always runs through the host.
- **Export** turns a **script** into a **prompter file** (made of **cues**), a **camera script**, a **B-roll list** and a **storyboard**.

## Example dialogue

> **Builder:** "When a guest asks for something shorter, does the answer go into the guest's file?"
> **Writer:** "A guest has no file. The ask goes to the host's agent, the answer lands in the host's script as a marked change, and everyone sees it. Only the person who asked, or the host, can undo it."
> **Builder:** "So the bold words are the cues?"
> **Writer:** "No. In the editor they are bold words. A cue is one short line in the prompter file."

## Flagged ambiguities

- "Cue" means two things: the code and the agent's tools call bold words "cue", while in recording a cue is one short prompter line. Say **bold words** for the first and **cue** only for the second.
- "Sound like me" (the command, do this) and "Sounds like me" (the check and its marks) are both meant; they are not a typo to fix.
- "Draft" in code and build notes is the **safety-net copy**, not a script or a browser script.
- "Switcher" is the older word for the file name's menu of **recent scripts**; newer docs say file name's menu.
