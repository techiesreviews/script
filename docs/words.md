# Words

What things are called in the script editor, so code, screens, docs and messages to Lex use his words. Read it before naming anything a person sees, writing a doc, or messaging Lex. Taken from the screens (`public/index.html`), `docs/features.md`, `docs/data-shape.md` and Lex's scripts playbook (`~/Projects/chat/youtube/shared/taste/scripts.md`), 2026-12-02 (TOOLS-516). Add a word here when a step brings in a new thing a person sees; Lex's choice of a word stands until he changes it.

Each line: **the word** — what it means. *Not:* words to avoid for it. `code:` the name the code uses, where it differs.

## The script

- **script** — the Markdown file being written, one video or livestream. *Not:* document, draft, file (in messages). `code:` `Document`, `doc`.
- **title** — the script's first `#` line. While a script is kept in the browser, its file name follows the title.
- **section** — a part of the script that starts with a `##` section title. A numbered section title (`## 1 · Hook (0:00–0:40)`) means its words are spoken. *Not:* chapter, segment, block. `code:` `heading`.
- **front matter** — the lines before the first section; the editor folds them away.
- **spoken words** — the words Lex says out loud. *Not:* copy, content, text body.
- **note** — a short bracketed line that is not spoken, such as `[SILENT: ]`. *Not:* reminder, stage direction. `code:` `note`. The `/` menu calls one kind "Silent note" (Lex picked "note", 2026-12-02).
- **`/` menu** — the parts offered when you type `/` at the start of a line or after a space: Hook, Intro, Problem, Point, Demo, Recap, Call to action, Close, Section, On screen, Silent note, B-roll (spoken lines only), Divider. `code:` `PARTS`.
- **bold words** — words marked with **B** or Ctrl/Cmd+B; they show orange and bold, like the prompter. *Not:* highlight, emphasis. `code:` `cue`, `**words**`; the agent's tools say cue too. Say "bold words" to Lex: in his prompter work a cue is a short speaking line (below).
- **link** — words with an address, shown as their words; the prompter opens it as it is read.
- **WordPress Dashboard** — what a script says in WordPress land (Lex, 2026-10-30, rule 13 of his script rules). *Not:* back end, backend, admin.

## Saving and opening

- **saves itself** — every change goes to the file on its own. There is no Save button and no "Saved" time.
- **orange dot / Not saved / Saving…** — the save state beside the file name: unsaved changes, a failed save, a save the person asked for (Ctrl/Cmd+S, Save mine, Allow saving, Markdown file; saves the editor makes on its own show nothing).
- **browser script** — a new script kept in the browser until it is moved to a file with Export → Markdown file. *Not:* local draft, cache.
- **file name's menu** — the menu of recent scripts under the file name. *Not:* tabs, sidebar. `code:` switcher (older lines in `docs/features.md` say switcher too).
- **new-script link** — a link with a script's words after `#new=`; opening it makes a new browser script with those words. *Not:* import link, share link.
- **"The file changed on disk"** — the question shown when another program or tab changed the file: Save mine, or Open that version.
- **"is gone" / Save a copy** — the line shown when the open script's file was renamed or deleted elsewhere; Save a copy puts its words in a new file. For a script the agent was still working in, the button is "Open it": it opens with its words, and offers the copy.
- **Deleted scripts** holds browser scripts for at least 30 days while the browser keeps the site's data. **Undo** on the row and **Restore** here both make a copy. **Restored** shows the original name. **Try again** retries a failed restore.
- **"In use elsewhere"** — what Delete says when another tab has the browser script open: nothing is deleted.
- **"Choose the script again"** means the editor refreshed the menu because the file changed or could not be checked. **"List changed"** and **"Couldn’t delete file"** mean Delete stopped without removing the script.
- **"Your agent’s reply couldn’t be saved"** means Delete stopped to keep the reply in this tab. The button says **Not deleted**.
- **"This browser can’t undo Delete"** means the browser lacks a way to move or restore the script safely. The script stays where it is.
- **Unsaved changes / Restore** — words that could not be saved come back under this name; Restore puts them back.
- **Unsaved changes / All copies** opens the list of safety-net copies you can read or download. **Original unknown** means the editor cannot confirm which script the copy belongs to. **Name also used by a moved or deleted script** means the copy can belong to that script or to a newer one. **In Deleted scripts** means it was put away with a deleted script. **File on this computer** stands in when the editor no longer knows the file's name. Choosing a copy here leaves the editor and every stored copy alone.

## Asks and the agent

- **your agent** — the person's own AI, connected over MCP ("Connect your agent"). In screens it may be "AI" ("AI working", "AI done"). *Not:* assistant, bot, copilot, built-in AI. The editor never calls an AI itself. An agent's pairing link waiting for the click reads "Connect <agent>", or "Connect linked agent" when the link has no name (or a name that copies the plain button, or has letters outside plain ASCII); it never reads "Connect your agent". At every width it has its warm tint and its own mark (that agent's logo, or the unknown agent's sparkle when it names none), never the MCP mark and never Share's chain.
- **ask** — a request to your agent on selected words, typed in the edit bar or picked as a command. *Not:* prompt, query, pin, request (in screens). `code:` `ask`.
- **edit bar** — the bar under selected words: **B**, the link icon and the ask input. *Not:* toolbar, popup, bubble menu.
- **command** — a ready-made ask: Shorter, Simpler, Sound like me, B-roll, Add B-roll, More (Explain how it works, Check facts, Find links). The command is "Sound like me" (do this); the button and its marks are "Sounds like me" (a check). Both are meant; don't make them match.
- **Sounds like me** — the check of the script against the voice guide; its marks show lines that don't sound like the person. *Not:* tone check, style check.
- **voice guide** — a Markdown file on how the person talks, picked in the Connect your agent menu ("Voice guide · …") and sent with Sounds like me asks.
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

- **Export** — the orange button last in the top bar. Its menu: Export all (.zip), Save to video folder, Markdown file (.md, browser scripts only), Camera script (.txt), Prompter (.md), B-roll list (.md), Storyboard (.html), Open in prompter.
- **prompter** — prompter.techies.tools, which scrolls the script while Lex records. *Not:* teleprompter, autocue.
- **prompter file** — `prompter.md`, the plain words the prompter reads; saved again as `recording-notes.md`.
- **cue** (prompter sense) — one short speaking line in the prompter file or recording notes. Not the editor's bold words.
- **camera script** — the spoken words only, as a `.txt` file.
- **video folder** — the folder of one video; **Save to video folder** writes the script, prompter file, B-roll list and pictures there.
- **take** — one recording attempt. It belongs to recording (the Prompter and Video Review lists), not to the editor; don't add it to the editor's screens.

## The site itself

- **preview** — https://preview-script.techies.tools, the newest tested version from `dev`, where Lex tries a change before it goes live (`docs/preview.md`). *Not:* staging, beta, test site.
- **live** — https://script.techies.tools, changed only when Lex says go.

## Working together

- **Share to edit** — the icon button that makes a link so others edit the script with you. *Not:* collaborate, invite.
- **host** — the person whose file it is; the host's file stays the only copy. **guest** — someone who joined from the link. *Not:* owner, collaborator, viewer.
- **caret** — where someone's typing is; other people's carets show with their name tags. *Not:* cursor (in docs).

## Words to avoid everywhere

- Explainer words and toasts: the screen shows what happens where it happens.
- Hype: game-changing, revolutionary, insane (rule 3 of Lex's script rules: a script sounds like a person who tested something).
- Segment labels in scripts: "the good news", "one more thing", "the bigger picture" (voice guide).
- Internal names in messages to Lex: block, para, anchor, relay, room, Durable Object, SHA. Say what he sees instead.
