## Behaviour changes

- Loop inbox: a held call longer than 300 characters is now shown whole under its question, in a box that scrolls (in `cn`, printed in full), so "Allow once" covers only text you could read. A command or other call longer than 20,000 characters cannot be shown whole and has no "Allow once"; choose "Don't allow" and the item is told a shorter call can be asked for (for a check in the plan, shorten the check). A file edit that long is shown by its path and can still be allowed, as "Allow once" for a file does not depend on what is written.
- Loop inbox: a line under the buttons says what "Allow once" covers. For a command it is exactly that command, once. For a file it is that tool's next call on the file by this loop, whatever it writes.

## Fixes

- `cn` loop inbox: a held command longer than 300 characters no longer reads as if it ended at the cut, and secrets in it are masked.
- A loop check command longer than 1,000 characters can now be held for approval instead of being recorded as refused.
