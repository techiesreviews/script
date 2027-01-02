# Feature list for `kit ux`

`kit ux` reads this file: it picks the entries whose Files a change touches and has a reviewer judge them against the
kit's house style. What the editor does is in [the project's feature list](../features.md). This list started with
TOOLS-670, and a feature joins when a change to it lands. Script has no `kit shots` command yet, so no entry has a
scripted try (Steps).

Each entry:

```
### F-<area>-<nn> <feature name>
- Try: <steps a user takes, in plain words>
- Good: <what a user should see and feel>
- Files: <globs of the source files that make it>
- Phone: yes | no
- Spec: <path of the test that pins it, or "none">
- Steps: <path of the scripted try, or "none yet (<why>)">
```

## Recovery

### F-recovery-01 Unsaved changes page
- Try: Choose Unsaved changes on the opening screen or in the script menu. Open a copy, download its words, go back with All copies, and press Refresh.
- Good: A new tab opens in the chosen theme and lists every unsaved text, with its script's name first and where it came from in smaller words below. One short line above the list counts what is open in another tab, unreadable or in an unsupported format, and is absent when there is nothing to count. An open copy shows its words and notes, never code, and Download words is the one orange button. A copy that changed meanwhile is refused, and the page asks to refresh. Nothing on this page changes a script. On a phone, every button and row is at least 44 px high, and nothing runs off the side. With enlarged text, long titles and button labels take more lines.
- Files: `public/unsaved.html`, `public/unsaved.css`, `public/unsaved-page.js`, `public/unsaved.js`, `public/unsaved-store.js`, `public/restored-key.js`
- Phone: yes
- Spec: `tests/unsaved-page.test.mjs`; in a real browser `scripts/smoke-unsaved.mjs`
- Steps: none yet (no kit shots command)

### F-recovery-02 Script menu and Deleted scripts
- Try: Press the script's name. Choose Deleted scripts, then restore a script with a long name. Do the same on a phone with the text at double size.
- Good: The menu lists the scripts, then Open a script, New script, Unsaved changes and Deleted scripts, in rows of one height at normal text size. Every row in Deleted scripts shows which script it restores. On a phone each of these rows is at least 44 px high. With enlarged text, rows take more lines, Deleted scripts takes the place of the menu until it closes, and nothing runs off the side.
- Files: `public/index.html`, `public/app.css`, `public/app.js`, `public/deleted-scripts.js`
- Phone: yes
- Spec: `tests/layout.test.mjs`, `tests/recovery-menu.test.mjs`; in a real browser `scripts/smoke-unsaved.mjs`
- Steps: none yet (no kit shots command)

## Editor

### F-editor-01 Top bar on a phone with enlarged text
- Try: On a phone with the text at double size, open a file with a long name that may not be written yet. Press the script's name, then Allow saving. Scroll down.
- Good: The bar takes the lines it needs. Nothing covers the script's name or another button, and nothing runs off the side. Allow saving takes at most two lines. The bar scrolls along with the page. At normal text size the bar stays one line and in view.
- Files: `public/app.css`, `public/index.html`
- Phone: yes
- Spec: `tests/changes.test.mjs`; in a real browser `scripts/smoke-unsaved.mjs`
- Steps: none yet (no kit shots command)
