# Several scripts are switched through the file name's menu, not tabs

The person works on one script at a time and switches through the file name's menu; there are no tabs and no side-by-side view. The agent can still work in other scripts meanwhile; their menu row shows "AI working", then an orange dot and "AI done". Lex chose this after trying the prototype ("We don't need the tabs, or side by side... just switch from the existing menu"), so adding tabs later would undo his choice.

Status: accepted (Lex, 2026-11-19, prototype round recorded in the Orbit comments of TOOLS-356; its sub-task TOOLS-357 "tabs and side by side" was cancelled the same day with his words; built in TOOLS-358, `docs/build/step-ad-several-scripts.md`).

## Consequences

- Each script comes back at its own scroll place and caret.
- Each script keeps its own safety-net copy, B-roll link and list, and Check flags by its own key, so two scripts with the same file name never mix (TOOLS-361, `docs/build/step-ae-own-keys.md`).
