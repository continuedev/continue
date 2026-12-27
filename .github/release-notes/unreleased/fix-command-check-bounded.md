## Fixes

- Very long or deeply nested terminal commands are checked quickly, and padding a command can no longer turn a refusal into a question. At Automatic a command too large to check in full is refused.
- A download that is run from inside a brace group, a script block or `cmd /c` now asks before running.
- A write to a permission or policy file is now seen beside, or redirected from, a git command that only reads.
