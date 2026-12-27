## Behaviour changes

- `cn`: a project's hooks are checked again before every hook event, not only at the start. If a project hook settings file or a script it runs changes after it was trusted, the project's hooks stop running, a notice says so once for each change, and tool calls and prompts are blocked until you put the trusted content back or accept the change with `continuous hooks trust`. `--trust-project-hooks` covers the content the run started with, not a later change. Your own hooks keep running.
