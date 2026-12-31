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
- Good: A new tab opens in the chosen theme and lists every unsaved text, with its script's name first and where it came from in smaller words below. One short line above the list counts what is open in another tab, unreadable or in an unsupported format, and is absent when there is nothing to count. An open copy shows its words, and Download words is the one orange button. A copy that changed meanwhile is refused, and the page asks to refresh. Nothing on this page changes a script. On a phone, every button, row and Copy details is at least 44 px high, and nothing runs off the side. With enlarged text, long titles and button labels take more lines.
- Files: `public/unsaved.html`, `public/unsaved.css`, `public/unsaved-page.js`, `public/unsaved.js`, `public/unsaved-store.js`
- Phone: yes
- Spec: `tests/unsaved-page.test.mjs`; in a real browser `scripts/smoke-unsaved.mjs`
- Steps: none yet (no kit shots command)
