/**
 * Which environment variables' values a free-text query holds. Narrower than
 * `secretValuesFromEnv`, which also takes every provider-prefixed variable
 * (`ANTHROPIC_MODEL`, `AZURE_OPENAI_DEPLOYMENT`): prose is full of model and
 * product names, so here the name has to say it holds a credential, and a
 * value that is one short word (`postgres`) cannot be told from a search term.
 */
import { urlHasCredentials } from "../scrubEnvironment";

import { secretValuesFromEnv } from "./envValues";
import { knownValueMatcher } from "./knownValues";

const CREDENTIAL_NAME =
  /(?:^|_)(?:KEY|TOKEN|SECRET|PASS|PWD|AUTH|COOKIE|HEADERS|CREDENTIALS?)(?:_|$)|(?:APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|CONNECTION_STRING)(?:_|$)/i;

const SHORT_WORD = /^[A-Za-z][a-z]{0,14}$/;

/** The names, never the values, of the credential variables found in `text`. */
export function envCredentialsIn(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  return Object.entries(env)
    .filter(([name, value]) => {
      if (!value || SHORT_WORD.test(value)) return false;
      if (!CREDENTIAL_NAME.test(name) && !urlHasCredentials(value)) {
        return false;
      }
      const values = secretValuesFromEnv({ [name]: value });
      return knownValueMatcher(values).find(text, "").length > 0;
    })
    .map(([name]) => name);
}
