## Fixes

- In the editor, Stop now ends a call to an MCP tool that is waiting for the server to deliver a changed tool list, and that wait gives up after 15 seconds: the call is not sent, or, if it already ran, its result is returned and marked as not checked.
- A server that announces two tool lists in a row is compared by the later one, in whatever order they arrive.
- An approval card whose MCP tool changed keeps the reason it was waiting beside what changed.
- A call to an MCP tool is now compared with what it was checked against when another conversation or tool reused its call id, or when many calls were checked in the meantime.
- The messages about a changed MCP tool no longer say its definition changed when it was only marked for approval, or that nobody approved it when a trusted server's change was accepted on sight.
