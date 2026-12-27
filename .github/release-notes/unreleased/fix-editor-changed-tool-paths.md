## Fixes

- In the editor, a call to an MCP tool is no longer run when the tool's definition changed after the call was checked, because its server reconnected or announced a new tool list while the approval card was open. The card says what changed, and so does the answer to the call.
- In the editor, the result of an MCP call whose tool changed while it was running now starts with a note saying so, and that call does not approve the new definition.
