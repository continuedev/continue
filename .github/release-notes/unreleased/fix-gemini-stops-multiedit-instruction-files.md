## Fixes

- Gemini replies that end abnormally are no longer shown as a normal or empty reply. A filtered reply or a blocked prompt names Gemini's reason and what to change; a malformed or unexpected tool call, an unsupported language and other failure reasons are reported as errors. A tool call that arrived whole before the output limit now runs.
- In the CLI, a file the model has just written can be edited without reading it first, unless something else has changed it since.

## Behaviour changes

- The IDE now reads `CODEX.md` as the agent file when there is no `AGENTS.md`, `AGENT.md` or `CLAUDE.md`, as the CLI already did.
