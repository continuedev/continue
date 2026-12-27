## Behaviour changes

- A local MCP server with a `caBundlePath` is no longer given your `SSL_CERT_DIR` beside it, in the editor and in `cn`, so it trusts the bundle and not also a folder of certificates. Name `SSL_CERT_DIR` in the server's `envPassthrough`, `envFile` or `env` to pass it.
- A local MCP server whose `caBundlePath` lists several files is not started, and the error says to put the certificates in one PEM file. Only the first file was used before, without a word.

## Fixes

- A relative `caBundlePath` of a local MCP server is looked up from the server's `cwd`; it was handed to the server as written.
- A leading `~/` in a local MCP server's `envFile` or `caBundlePath` is your home folder; it was looked up as a folder named `~` under `cwd`.
