## Fixes

- `cn` no longer offers "always allow" for a command containing `*` or `?`. The saved rule read them as wildcards and allowed other commands too.
- `cn` no longer offers "always allow" for a call that touches a protected path (your policy files, config files or secrets, while that check is on), because the saved rule could not stop the next ask. You can still allow the one call.
- The "always allow" choice shows the whole rule it saves instead of cutting it off.
- `continuous permissions list` marks rules that can never apply (unknown tool name, a pattern that cannot work, or covered by an earlier or stricter rule) and says why. It no longer reports `cn`'s own tool names as unknown, or `*` as unreadable.
