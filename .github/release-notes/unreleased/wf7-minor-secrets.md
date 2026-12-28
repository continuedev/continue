## Fixes

- The secret scan no longer treats JavaScript and TypeScript source named after a dotenv file (`.env.d.ts`, `.env.ts`, `.env.js`) as a credential file. Such a file is scanned like any other code, so a name-based finding in it is not raised one confidence step.
- A fetch URL with a secret in its host name (`https://<token>.example.com/`) is now refused like one with a secret in its path or query: the host name leaves in the DNS lookup. In a host name, a key shape counts, and so does the value of an environment variable named like a credential (a key, token, secret or password), in any letter case.
