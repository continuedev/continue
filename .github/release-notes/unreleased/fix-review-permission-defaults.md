## Fixes

- A tainted session now asks before a command writes an instruction file through a redirect with no space (`echo x>>AGENTS.md`) or after a `cd` into a rules folder.
- A tainted session no longer asks, as an instruction-file change, about a command that only reads or copies from one (`mkdir -p out && cat AGENTS.md`, `cp AGENTS.md /tmp/backup.md`).
- In the editor, the edit tools now judge a file reached through a link or a Windows short name by the file it really is, as cn does.
- cn's reason for not offering "Always allow" names a redirect or a chain only when the command has one, and no longer says to run the sides of a pipe one at a time.
- A cn permission rule with `*` or `?` now matches a command sent with a leading space.
- With "Ask before a command writes to a path built when it runs" on, a redirect with no space before it (`echo x>$d`) now asks, like the spaced form.
- A tainted session now asks before a copy or move writes into a folder with a dot in its name, moves a file into a rules folder, or copies with `xcopy` or `robocopy` onto an instruction file.
- A tainted session now follows a `cd` inside `if` or `while`, and into a `bash -c` or `pwsh -Command` that comes after it.
