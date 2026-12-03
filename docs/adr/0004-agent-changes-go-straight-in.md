# The agent's changes go straight into the text, marked, with Undo on its name tag

When the agent answers an ask with new or added words, the words go straight into the script, stay lightly marked, and the agent's name tag carries an Undo. This replaced a before/after view with Keep / Undo. It is the same for everyone's asks, guests' too. We chose fewer clicks and a script that always reads as it is, over reviewing each change before it lands.

Status: accepted (Lex, 2026-10-28, plan decision B; `docs/build/step-f-straight-in.md`; the mark's end after scrolling past or 60 minutes is `docs/build/step-m-marks-fade.md`).

## Consequences

- An answer is refused if the asked words changed before it arrived, so it never lands on the wrong words.
- Notes stay beside the text until closed with ✕; "Sounds like me" marks stay suggestions until "Use this"; B-roll shots and sketches keep their own Keep / Undo.
- In a shared script the change lands in the host's script under the agent's name, so the host's own Undo never takes it back.
