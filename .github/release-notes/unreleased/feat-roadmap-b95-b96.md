## Fixes

- A terminal command with deeply nested substitutions no longer stalls the permission check for minutes, and a command of many words is checked faster. One of many thousands of words can still take tens of seconds.
- A terminal allow rule no longer covers a command that holds a NUL, vertical tab, form feed, non-breaking space or other Unicode space outside quotes: the shell reads it differently from the rule, so the command asks.
