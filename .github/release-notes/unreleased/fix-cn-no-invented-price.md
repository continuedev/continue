## Behaviour changes

- The terminal agent no longer prices a model with no known price at $1 and $2 per million tokens. Its cost reads "unspecified", and a session that mixes priced and unpriced requests shows the priced sum as "at least". A price written on the model (`pricing:`) now counts in the session cost.
- In `--format stream-json`, `costUsd` and `totalCostUsd` are the string "unspecified" for such a model, and `schemaVersion` is 2.
- `ANTHROPIC_API_KEY` no longer rewrites `config.yaml`. The key is used from the environment and nothing is written.
- The terminal agent's first run asks for no key when a `config.yaml` exists or `ANTHROPIC_API_KEY` is set, and the question can be skipped with Enter.

## Fixes

- A config or model that fails to load is shown in the terminal agent with what to change, instead of "Model: Loading..." and messages that went nowhere.
- A `${{ secrets.NAME }}` that was not found is reported by name instead of being sent as the API key.
- `--max-budget-usd` says when it cannot be enforced because the price is unspecified.
