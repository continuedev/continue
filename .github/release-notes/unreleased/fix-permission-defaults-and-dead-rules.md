## Fixes

- "Check shell commands before running them" is off unless you turn it on, and the terminal agent (`cn`) and Loop's item checks now follow that. Both checked commands anyway.
- `cn` no longer offers "always allow" for a command whose saved rule could never apply, such as a chain (`a && b`), a pipe, a redirect or a substitution. The prompt says why.
- `continuous audit suggest` says to raise an area from Manual to Cautious when Manual is why no Always rule can be suggested.
- With `taintedSessionRule: ask`, a session that has read untrusted content now asks before it writes `AGENTS.md`, `CLAUDE.md` or a rules file, or creates a rule.
