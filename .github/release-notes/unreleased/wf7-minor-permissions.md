## Fixes

- The network-path protection now sees a UNC path whose host is a PowerShell subexpression (`\\$(hostname)\share\f.txt`) when it is written in curly quotes or attached to an option (`-Path:\\$(hostname)\share`). It asks before the command contacts the other computer, as the plainly quoted form already did.
