# TOOLS-650: saving never replaces hand-written B-roll notes, or another video's

Card TOOLS-650. A catch-up review (TOOLS-647) of the Studio Helper work found two faults: every save of a script wrote over `b-roll.md` in the video's folder, and a save that finished after switching scripts put the new script's list and cues in the old video's folder.

## What changed

- `public/studio-helper.js` keeps a fingerprint of what the editor last wrote to `b-roll.md` and `prompter.md` and writes them again only when the file still has those words, is empty or is missing. `recognise` runs when a script opens and takes over a file whose words are exactly the script's current export, so folders from before this change keep updating.
- `public/saving.js` takes the list and cues (`extras`) in the same moment as the script's text, and a waiting save keeps them (`public/save-queue.js`). Before, `writeHandle` compared the saved script with the open one and left the files out when they differed. That kept the wrong list out of the folder, but a script left while its save was on its way never got its own last list. The release review found this.
- A script kept aside in the browser has no list or cues with it. Saving it later writes only the script.

## Known limits

- `recognise` also takes over a file someone else wrote with exactly the same words as the export. Nothing is lost then.
- A `b-roll.md` written by the old editor before the list's last change can't be told from one changed by hand. It stays as it is and does not update. A looser match could write over hand-made edits. Way out: delete the file, and the next save writes it anew.
- `techies:helperready` can fire before `app.js` listens, on a very fast start. Older than this card and not changed here.

## Checks

- `tests/suite-video-folder.test.mjs`: "leaving a video while its save is on its way" and "is waiting behind another" run the real saving module over a helper folder with the script's file held. Both red on the code before the release review, green now.
- The same file: "a script saved without cues or a list writes only the script", and "an old b-roll.md from before the list's last change is left as it is, and a deleted one is written anew".
- `tests/room.test.mjs`: "one Ctrl+Z brings back whole paragraphs taken from the top, or takes back ones put there" covers a change at the very start of a shared script (TOOLS-478), which the release review found untested.

## Done

Done when 1: met — a hand-written `b-roll.md` or `prompter.md` stays as it is after a save (`tests/suite-video-folder.test.mjs`).

Feature list: updated (`docs/features.md`, B-roll and cues in a Studio Helper folder).
