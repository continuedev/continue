## Fixes

- `cn` hooks on Windows: `${CLAUDE_PROJECT_DIR}` (and the `CONTINUOUS_` and `CONTINUE_` spellings) in a hook's command line is filled in again after the script given to an `sh -c` or `bash -c`. Before, everything after the first `sh -c` was left as written, so a later `node "${CLAUDE_PROJECT_DIR}/check.js"` on the same line failed. `-c` is also recognised inside an option group such as `sh -ce`.
- `cn`: Resume (Enter on the empty prompt) goes on from a stopped partial reply when a notice, such as a failed hook, arrived after Stop. Before, the notice was the last item in the chat, so Resume sent the last message again instead of continuing the reply.
