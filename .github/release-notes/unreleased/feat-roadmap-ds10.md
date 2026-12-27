## Fixes

- The network-path protection now sees a UNC path written in curly quotes (`Get-Content “\\host\share\f.txt”`), which PowerShell opens like a plainly quoted one, and a path given attached to an option or assignment (`--path=\\host\share`, or PowerShell's `-Path:\\host\share`). These ask before the command contacts the other computer.
