# Bold words are saved as standard Markdown bold

Bold words are saved as `**words**`, the standard Markdown bold. An earlier `==words==` mark was dropped before it was ever released, because it clashed with comparisons written in scripts (`name=="Lex"`) and reviews kept finding new cases. Changing the format again later would mean converting every saved script, so it is hard to undo.

Status: accepted (fleet lead, after the release review of PR #14; `docs/build/step-p-cues.md`, "Off means off, and `**`"). Bold marking is always on since Lex's choice of 2026-11-06 (`docs/build/step-s-bold-always-on.md`).

## Consequences

- Any Markdown tool shows the words bold, and no comparison rules are needed to tell a mark from code in a script.
- The prompter file still holds plain words: the prompter shows `**` as asterisks today, and showing bold there is the prompter's own job.
- The code and the agent's tools still call them "cue"; the screens and messages to Lex say bold words (`docs/words.md`).
