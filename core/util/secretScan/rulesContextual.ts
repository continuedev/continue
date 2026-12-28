/**
 * Contextual and entropy rules: a value is a secret because of the name next
 * to it, not because of its own shape. They are the source of false positives,
 * so none is `high`: the outbound profile never runs them, and the at-rest
 * profile (local files, where over-reporting costs a review) does.
 *
 * Origin: all written for this project. The name lists follow the secret-name
 * patterns of `core/util/scrubEnvironment.ts`; the structure of the checks
 * (name, delimiter, value, entropy gate) is the one gitleaks' generic rule and
 * detect-secrets' keyword detector use, without taking their patterns.
 */
import { hasLetterAndDigit } from "./heuristics";
import type { SecretRule } from "./types";
import { looksLikePath, plausibleAssignedSecret } from "./valueShape";

/**
 * Files where a `NAME=value` is a fixture, an example or a sample: tests,
 * mocks, fixtures, examples, docs and the like. The provider-key rules still
 * run there; only the name-based guess is skipped.
 */
export const TEST_AND_EXAMPLE_PATHS: readonly RegExp[] = [
  /(?:^|\/)(?:tests?|__tests__|__mocks__|__fixtures__|fixtures?|testdata|mocks?|examples?|samples?|e2e)\//i,
  /\.(?:test|spec|vitest|e2e|stories)\.[cm]?[jt]sx?$/i,
  /(?:^|[._-])(?:test|tests|spec|fixture|fixtures|mock|example|sample)\.[a-z]+$/i,
  /\.(?:example|sample|template|dist)$/i,
  // config/example.env, infra/example.tfvars: the third pattern does not look
  // past a slash. Only secret-file extensions, so src/test.ts is still scanned.
  /(?:^|\/)(?:test|tests|spec|fixture|fixtures|mock|example|sample)\.(?:env|tfvars)$/i,
];

/**
 * Files that exist to hold secrets: dotenv files and the credential files of
 * common tools. Matched against the forward-slashed path. A name-based finding
 * in one of them weighs more (X16k): see `isSecretFilePath`.
 */
export const SECRET_FILE_PATHS: readonly RegExp[] = [
  // .env, .env.production, .env.local.backup
  /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)*$/i,
  // prod.env, conf/app.env
  /(?:^|\/)[^/]+\.env$/i,
  /(?:^|\/)\.envrc$/i,
  /(?:^|\/)\.aws\/credentials$/i,
  /(?:^|\/)\.docker\/config\.json$/i,
  /(?:^|\/)(?:\.git-credentials|[._]netrc|\.npmrc|\.pypirc|\.pgpass)$/i,
  /(?:^|\/)credentials\.json$/i,
  /(?:^|\/)secrets\.(?:json|ya?ml|toml)$/i,
  /\.tfvars$/i,
];

/**
 * JavaScript and TypeScript source, declaration files included. A file named
 * `.env.d.ts` or `.env.ts` is code about the environment, not a dotenv file.
 */
const SCRIPT_SOURCE_PATH = /\.[cm]?[jt]sx?$/i;

/**
 * Whether `path` is a `.env` or credential file. False for a test, fixture or
 * example path (`.env.example`, `tests/.env`): those hold samples, and the
 * name-based rules do not run there at all. False for script source too
 * (`.env.d.ts`): it is scanned like any other code.
 */
export function isSecretFilePath(path: string): boolean {
  const p = path.split(String.fromCharCode(92)).join("/");
  if (TEST_AND_EXAMPLE_PATHS.some((re) => re.test(p))) return false;
  if (SCRIPT_SOURCE_PATH.test(p)) return false;
  return SECRET_FILE_PATHS.some((re) => re.test(p));
}

const NOT_A_VALUE =
  /^(?:\$|\{\{|<|%|process\.|os\.|env\.|config\.|self\.|this\.|args\.|settings\.|secrets\.|getenv|\.{0,2}\/)/i;

/** Looks like generated secret text rather than an identifier or a word. */
function looksGenerated(value: string): boolean {
  if (NOT_A_VALUE.test(value)) return false;
  if (value.includes("://") || /^[A-Za-z]:[\\/]/.test(value)) return false;
  // model names, versions, slugs: lowercase words joined by - . or _
  if (/^[a-z0-9]+(?:[-._][a-z0-9]+)+$/.test(value)) return false;
  if (/^\d+$/.test(value)) return false;
  return hasLetterAndDigit(value) || value.length >= 24;
}

const NAME_WORDS =
  "api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|pwd|credentials?|private[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret";

/**
 * Query parameters that carry a signature, a session or a one-time code and
 * whose name has none of NAME_WORDS (`env-secret-assignment` takes those, so
 * one value is never reported by both rules).
 */
const QUERY_NAMES =
  "sig|signature|x-amz-signature|x-goog-signature|key|code|auth|jwt|sessionid|sid";

/** A character a query value can hold, as written in prose, markdown or JSON. */
const QUERY_CHAR = String.raw`[^\s&#"'\x60<>)\]},;\\]`;

/** The value as the server reads it: `%2B` and `%3D` back to `+` and `=`. */
function percentDecoded(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const CONTEXTUAL_RULES: readonly SecretRule[] = [
  {
    id: "connection-string-password",
    kind: "connection-string",
    description: "Password in a URL (user:password@host)",
    class: "contextual",
    confidence: "medium",
    regex:
      /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"<>]+:([^\s@/'"<>]{3,})@[^\s'"<>/]+/gi,
    group: 1,
    keywords: ["://"],
    allowlist: {
      patterns: [/^(?:pass|secret|root|admin|postgres|test|user|pwd|db)$/i],
      substrings: ["password", "passwd"],
    },
    origin: "own (masker URL_USERINFO)",
  },
  {
    id: "bearer-token",
    kind: "bearer-token",
    description: "Authorization header value (Bearer ...)",
    class: "contextual",
    confidence: "medium",
    regex: /\bbearer\s+([A-Za-z0-9._~+/=-]{20,})/gi,
    group: 1,
    entropy: 3.5,
    keywords: ["bearer"],
    validate: (value) => !NOT_A_VALUE.test(value) && !looksLikePath(value),
    origin: "own (masker HEADER)",
  },
  {
    id: "env-secret-assignment",
    kind: "env-secret",
    description:
      "NAME=value where the name says secret, key, token or password",
    class: "contextual",
    confidence: "medium",
    regex: new RegExp(
      String.raw`(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]*(?:${NAME_WORDS})(?:[_-](?:key|value|id|secret|token|str|string)){0,2}["']?\s*[:=]\s*["'\x60]?([^\s"'\x60,;#&]{8,})`,
      "gi",
    ),
    group: 1,
    entropy: 3,
    keywords: ["key", "secret", "token", "passw", "pwd", "credential", "auth"],
    // looksGenerated drops the obvious non-values; plausibleAssignedSecret then
    // applies the X11a shape tests (code, paths, ids, length and entropy by name).
    // In a .env or credential file a weak name is judged like a strong one (X16k).
    validate: (value, context, where) =>
      looksGenerated(value) &&
      plausibleAssignedSecret(value, context, {
        secretFile: where?.secretFile,
      }),
    skipPaths: TEST_AND_EXAMPLE_PATHS,
    origin: "own (masker ASSIGN, scrubEnvironment names)",
  },
  {
    id: "query-credential",
    kind: "query-credential",
    description:
      "URL query parameter that carries a signature, a session or a code (?sig=, &X-Amz-Signature=, ?key=)",
    class: "contextual",
    confidence: "medium",
    // A parameter starts after `?`, `&`, `;` or the `&` that JSON writes as an
    // escape. The value stops at the next parameter, the fragment, a quote and
    // the punctuation that closes a URL in prose, markdown or JSON; it never
    // ends in the punctuation that ends a sentence.
    regex: new RegExp(
      String.raw`(?:[?&;]|&amp;|\\u0026)(?:${QUERY_NAMES})=(${QUERY_CHAR}{15,}(?![.!?:*])${QUERY_CHAR})`,
      "gi",
    ),
    group: 1,
    entropy: 3.5,
    keywords: ["sig", "key=", "code=", "auth=", "jwt=", "sessionid=", "sid="],
    // The shape tests read the decoded value: an encoded signature would
    // otherwise look like a `%NAME%` reference, and encoded JSON would not look
    // like code. A base64url value has `-` and `_` and is not a slug.
    validate: (value, context) => {
      const decoded = percentDecoded(value);
      return (
        looksGenerated(decoded) &&
        plausibleAssignedSecret(decoded, context, { wordSlugsOnly: true })
      );
    },
    // `key`, `code` and `sid` also name documents and pages: text that is used
    // again keeps its links until the false-positive rate is measured.
    recordsOnly: true,
    skipPaths: TEST_AND_EXAMPLE_PATHS,
    origin: "own (X16i)",
  },
  {
    id: "generic-secret",
    kind: "generic-secret",
    description:
      "A quoted high-entropy string assigned to a name that contains secret, token, key or password",
    class: "entropy",
    confidence: "low",
    regex: new RegExp(
      String.raw`(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]*(?:${NAME_WORDS})[A-Za-z0-9_.-]*["']?\s*[:=]\s*["'\x60]([A-Za-z0-9+/_.=-]{24,})["'\x60]`,
      "gi",
    ),
    group: 1,
    entropy: 4,
    keywords: ["key", "secret", "token", "passw", "pwd", "credential"],
    validate: (value) => looksGenerated(value) && !looksLikePath(value),
    skipPaths: TEST_AND_EXAMPLE_PATHS,
    origin: "own",
  },
];
