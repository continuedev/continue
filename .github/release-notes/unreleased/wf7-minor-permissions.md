## Fixes

- The network-path protection now sees a UNC path whose host is a PowerShell subexpression (`\\$(hostname)\share\f.txt`) when it is written in curly quotes or attached to an option (`-Path:\\$(hostname)\share`). It asks before the command contacts the other computer, as the plainly quoted form already did.
- In a session that has read untrusted content, a command that moves into a rules folder and then pipes a file name to `xargs` (`cd .continuous/rules; echo a.md | xargs rm`) is now seen as a change to an instruction file and asks, as the same command without the `cd` already did.
- An MCP tool call whose path argument is a UNC path to this computer (`\\localhost\c$\Users\me\notes.txt`) no longer makes the permission check fail with "File URL path must be absolute". The path is judged like any other, and the admin share of a drive is followed to the file it names on that drive.
