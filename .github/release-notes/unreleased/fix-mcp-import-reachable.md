## New

- "Import from…" in the MCP servers settings reads Claude Desktop, Claude Code, Cursor, VS Code, OpenCode, Cline and Roo Code files, shows what each server would run before saving, and `continuous mcp import` does the same in the terminal.

## Fixes

- A credential in a server's address added with the form or `mcp add` is stored and sent exactly as typed, no longer URL-decoded.
- An imported server's credential given as a command argument is stored as a secret, not written to config.yaml.

## Behaviour changes

- Import asks before saving a command server, and refuses a server the add form's safety check would block.
