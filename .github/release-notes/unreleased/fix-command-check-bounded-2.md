## Fixes

- A deny rule written with the tool's own name (`run_terminal_command`), with surrounding spaces, or in a folder or assistant configuration now still refuses a command too large to read.
- At Automatic, a command too large to read is refused even when the shell check also has a warning about it.
- A command holding a single word of several megabytes is refused by the built-in safety check, where it was only asked about.
- A deny or ask rule on a word such as `straße` now applies to long commands too.
- A deny or ask rule now applies to a command quoted inside more scripts than are read (`bash -c` within `bash -c`).
- At Automatic, an MCP call whose arguments are too large or too deeply nested to check is now refused. Send fewer items, or flatter arguments, in each call.
