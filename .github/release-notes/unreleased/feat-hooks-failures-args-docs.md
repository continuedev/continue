## New

- A command hook can set `command_windows`, used in place of `command` on Windows.
- Hooks get `CONTINUOUS_PROJECT_DIR` in their environment, and `${CLAUDE_PROJECT_DIR}` and `${CONTINUOUS_PROJECT_DIR}` are filled in for hooks with `args` and, on Windows, in shell hook commands (not in a script passed to `sh -c` or `bash -c`, which expands them itself).
- There is a new hooks page in the docs for the CLI.

## Behaviour changes

- A hook that fails or times out is now reported on screen (on stderr in `-p` and `serve` runs), once per hook and reason, with what to do. This includes `async` hooks, whose failures used to be silent.

## Fixes

- Two hooks with the same `command` and different `args` both run; only the first used to.
- On Windows, a `.cmd` or `.bat` file used with `args` is reported as a failed hook, instead of an internal hooks error.
- In `-p` runs, warnings about untrusted project hooks and other notices reach stderr; they used to be dropped.
