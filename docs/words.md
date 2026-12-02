# Words

What things are called in the script editor, so code, screens, docs and messages to Lex use his words. Read it before naming anything a person sees, writing a doc, or messaging Lex. Taken from the screens (`public/index.html`), `docs/features.md`, `docs/data-shape.md` and Lex's scripts playbook (`~/Projects/chat/youtube/shared/taste/scripts.md`), 2026-12-02 (TOOLS-516). Add a word here when a step brings in a new thing a person sees; Lex's choice of a word stands until he changes it.

Each line: **the word** — what it means. *Not:* words to avoid for it. `code:` the name the code uses, where it differs.

## The script

- **script** — the Markdown file being written, one video or livestream. *Not:* document, draft, file (in messages). `code:` `Document`, `doc`.
- **title** — the script's first `#` line. The file name follows it.
- **section** — a part of the script that starts with a `##` section title. A numbered section title (`## 1 · Hook (0:00–0:40)`) means its words are spoken. *Not:* chapter, segment, block. `code:` `heading`.
- **front matter** — the lines before the first section; the editor folds them away.
- **spoken words** — the words Lex says out loud. *Not:* copy, content, text body.
- **reminder** — a short bracketed line that is not spoken, such as `[SILENT]`. *Not:* stage direction, note (in screens and messages). `code:` `note`.
- **bold words** — words marked with **B** or Ctrl/Cmd+B; they show orange and bold, like the prompter. *Not:* highlight, emphasis. `code:` `cue`, `**words**`; the agent's tools say cue too. Say "bold words" to Lex: in his prompter work a cue is a short speaking line (below).
- **link** — words with an address, shown as their words; the prompter opens it as it is read.
- **WordPress Dashboard** — what a script says in WordPress land (script rule 13). *Not:* back end, backend, admin.

## Saving and opening

- **saves itself** — every change goes to the file on its own. There is no Save button and no "Saved" time.
- **orange dot / Not saved / Saving…** — the save state beside the file name: unsaved changes, a failed save, a save under way.
- **browser script** — a new script kept in the browser until it is moved to a file with Export → Markdown file. *Not:* local draft, cache.
- **file name's menu** — the menu of recent scripts under the file name. *Not:* tabs, sidebar. `code:` switcher.
- **"The file changed on disk"** — the question shown when another program or tab changed the file: Save mine, or Open that version.
- **Unsaved changes / Restore** — words that could not be saved come back under this name; Restore puts them back.

## Asks and the agent

- **your agent** — the person's own AI, connected over MCP ("Connect your agent"). In screens it may be "AI" ("AI working", "AI done"). *Not:* assistant, bot, copilot, built-in AI. The editor never calls an AI itself.
- **ask** — a request to your agent on selected words, typed in the edit bar or picked as a command. *Not:* prompt, query, pin, request (in screens). `code:` `ask`.
- **edit bar** — the bar under selected words: **B**, the link icon and the ask input. *Not:* toolbar, popup, bubble menu.
- **command** — a ready-made ask: Shorter, Simpler, Sound like me, B-roll, Add B-roll, More (Explain how it works, Check facts, Find links).
- **Sounds like me** — the check of the script against Lex's voice guide; its marks show lines that don't sound like him. *Not:* tone check, style check.
- **voice guide** — a Markdown file on how the person talks, picked in the file name's menu ("Voice guide · …") and sent with Sounds like me asks.
- **name tag** — the agent's or a person's name beside a change; **Undo on the name tag** takes that change back. *Not:* badge, chip.
- **marked change** — the agent's new words, lightly marked until scrolled past or after 60 minutes. *Not:* diff, suggestion.

## B-roll and the storyboard

- **A-roll** — Lex on camera saying the spoken words. A shot's "Over" column names the A-roll line it plays over.
- **B-roll** — what shows on screen over the spoken words. *Not:* overlay, cutaway, insert.
- **shot** — one B-roll item: what to show, the A-roll line it goes over, how to make it. Kinds: **B-roll**, **Screen recording**, **Motion plate**. *Not:* clip, scene, asset.
- **B-roll list** — the Markdown file of shots linked to the script. *Not:* shot list, B-roll file.
- **Storyboard** — the view with every shot's picture next to its words; the other view is **Script**. *Not:* board, gallery.
- **sketch** — a shot's picture: a **line drawing** (Lex's style: indigo and orange lines, with him in it) or a **picture** the agent uploaded. *Not:* thumbnail, image (in screens).
- **"Check"** — the flag on a shot whose spoken words changed since it was planned. *Not:* warning, stale.
- **Keep / Undo, Keep all / Undo all** — accept or take back the agent's shots and pictures. *Not:* accept, reject, approve.
- **"Moved here"** — the label on a shot that moved to a joined paragraph.

## Export and the prompter

- **Export** — the orange button last in the top bar: Export all, Save to video folder, Markdown file, camera script, prompter file, Open in prompter.
- **prompter** — prompter.techies.tools, which scrolls the script while Lex records. *Not:* teleprompter, autocue.
- **prompter file** — `prompter.md`, the plain words the prompter reads; saved again as `recording-notes.md`.
- **cue** (prompter sense) — one short speaking line in the prompter file or recording notes. Not the editor's bold words.
- **camera script** — the spoken words only, as a `.txt` file.
- **video folder** — the folder of one video; **Save to video folder** writes the script, prompter file, B-roll list and pictures there.
- **take** — one recording attempt. It belongs to recording (the Prompter and Video Review lists), not to the editor; don't add it to the editor's screens.

## Working together

- **Share to edit** — the icon button that makes a link so others edit the script with you. *Not:* collaborate, invite.
- **host** — the person whose file it is; the host's file stays the only copy. **guest** — someone who joined from the link. *Not:* owner, collaborator, viewer.
- **caret** — where someone's typing is; other people's carets show with their name tags. *Not:* cursor (in docs).

## Words to avoid everywhere

- Explainer words and toasts: the screen shows what happens where it happens.
- Hype: game-changing, revolutionary, insane (script rule 3).
- Segment labels in scripts: "the good news", "one more thing", "the bigger picture" (voice guide).
- Internal names in messages to Lex: block, para, anchor, relay, room, Durable Object, SHA. Say what he sees instead.
