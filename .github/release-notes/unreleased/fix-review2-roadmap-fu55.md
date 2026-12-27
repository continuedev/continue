## Fixes

- A local MCP server in `config.json` is started when your top-level `requestOptions.caBundlePath` lists several files. It is given the first file, and a config warning says to put the certificates in one PEM file to give it all of them.
