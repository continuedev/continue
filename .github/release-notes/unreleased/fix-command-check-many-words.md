## Fixes

- A command with many words is checked in seconds instead of about a minute, and every check reads every word of it, including those past the first 800.
- A command too large to check asks and says so; where a deny rule could be what it breaks, it is refused.
