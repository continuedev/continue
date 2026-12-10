# Continue: read the route's own facts from the listing

- Upstream: `continuedev/continue`, mapped at `5522c6f4`
  (packages/config-yaml/src/schemas/models.ts, core/config/types.ts `ModelDescription`).
  Deliverables: `client/check.ts` (reference client, bun/node) and `server/` (a
  listing item whose `describedby` carries the provider-layer facts document
  `examples/facts/openrouter.claude-sonnet-5.5.json` inline, contract H4).
- Integration point: where a hub/local model config is loaded into
  `ModelDescription` — facts `limit.context`/`limit.output` would feed the same
  fields, under explicit user configuration (C4). Only the `describedby` extension
  is read; native listing members are untouched.
- Behavior: decode `describedby` data, verify size and sha256 over the exact bytes,
  read limits type-checked; any failure is a warning and behavior is unchanged (C1-C5).
- Verification: `bun client/check.ts server/listing.json` prints
  `{"model":"anthropic/claude-sonnet-5.5","layer":"provider","context":1000000,"output":128000}`
  with digest and size verified. Not wired into a Continue checkout; the checker is
  the contract logic the config load path would call.
