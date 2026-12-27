## New

- A tool call that was repaired or reinterpreted is marked "Recovered" on its card, with what changed: a call written as text, another tool's name, arguments that were not valid JSON, or a value read as a different type. The terminal agent prints a line under the call, including when a hook changed its arguments.

## Behaviour changes

- In the editor, a tool call whose arguments are not valid JSON and cannot be repaired without loss (`True` for `true`, an unquoted value, two objects in a row) is not run. The model is told the arguments were not valid JSON and how to write them.
- In the terminal agent, an object or list sent for a text argument is turned into text before the permission check, as the editor does.

## Fixes

- In the editor, a tool call whose arguments had only a trailing comma or a line break written inside a string was checked with what could be read from them and then run with no arguments. It now runs with all of them.
- In the editor, an object or list sent for a text argument is turned into text before the permission check, so the check judges what the tool gets.
