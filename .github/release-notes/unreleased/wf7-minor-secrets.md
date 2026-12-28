## Fixes

- The secret scan no longer treats JavaScript and TypeScript source named after a dotenv file (`.env.d.ts`, `.env.ts`, `.env.js`) as a credential file. Such a file is scanned like any other code, so a name-based finding in it is not raised one confidence step.
