## New

- "Add MCP server": after a test, the form shows the tools and the command line or address (credentials hidden) with a ticked box to approve them when saving. A tool the server adds or changes later still waits for your approval, and so does one whose description reads like instructions.

## Behaviour changes

- Importing MCP servers now also moves a credential in a remote server's address (query or path) or headers into a `${{ secrets.NAME }}` reference, and lists where each one was taken from. A server with a credential that cannot be moved (a password in the address, another tool's `${...}` variable) is not imported and says what to change.
