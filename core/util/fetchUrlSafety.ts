import {
  DEFAULT_RULES,
  knownValueMatcher,
  scanText,
  secretValuesFromEnv,
  shannonEntropy,
  type KnownValueMatcher,
} from "./secretScan";
import { envCredentialsIn } from "./secretScan/queryEnvValues";
import { classifyHost } from "./networkAddress";
import { isPublicTld } from "./publicTlds";
import {
  hostInNetSet,
  normalizeHost as canonicalHost,
} from "../tools/permissions/destinations";

/**
 * Checks on a URL before a fetch tool connects to it (plans/research/
 * web-search-and-fetch.md, gaps G3, G4, G10). A URL the model builds is bytes
 * it chooses and a server it names receives, so a secret in the path or query
 * is an exfiltration channel. Nothing here prints a matched value.
 */

export function assertFetchableScheme(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `Refused: only http and https URLs can be fetched (this one is ${url.protocol})`,
    );
  }
}

export function assertNoUserinfo(url: URL): void {
  if (url.username || url.password) {
    throw new Error(
      "Refused: the URL has a user name or password in it. Credentials are never sent in a URL",
    );
  }
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A percent-encoded key is still the key. */
function bothSpellings(sent: string): string {
  return `${sent}\n${decoded(sent)}`;
}

/**
 * A secret-shaped value in text that is about to be sent: its rule kind and
 * its fingerprint under this process's salt, never the value. Two values are
 * the same secret when their fingerprints are equal.
 */
export interface SentSecret {
  kind: string;
  fingerprint: string;
}

/**
 * The scan of text that is about to be sent to another server. The
 * `secretscan:allow` marker is for files and does not apply: the model writes
 * this text, so it could write the marker too.
 */
function sentSecrets(text: string, known: KnownValueMatcher): SentSecret[] {
  return scanText(text, "outbound", { known, allowMarker: "" }).map((f) => ({
    kind: f.kind === "known-value" ? "a secret from your environment" : f.kind,
    fingerprint: f.fingerprint,
  }));
}

const kindsOf = (secrets: readonly SentSecret[]) => [
  ...new Set(secrets.map((s) => s.kind)),
];

function secretsInText(
  sent: string,
  env: Readonly<Record<string, string | undefined>>,
): SentSecret[] {
  return sentSecrets(
    bothSpellings(sent),
    knownValueMatcher(secretValuesFromEnv(env)),
  );
}

/**
 * Rule kinds of secret-shaped values in text that is about to be sent to
 * another server. The kinds never hold the value.
 */
export function secretKindsInText(
  sent: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  return kindsOf(secretsInText(sent, env));
}

/** The host of a URL as it was written. The parser lower-cases it, and a key shape has a case. */
function writtenHost(rawUrl: string): string {
  const authority =
    /^\s*[a-z][a-z0-9+.-]*:[\\/]{2}([^\\/?#]*)/i.exec(rawUrl)?.[1] ?? "";
  return authority.slice(authority.lastIndexOf("@") + 1);
}

/** The syntax of a host name: labels of letters, digits and inner hyphens, joined by dots. */
const HOST_NAME_SYNTAX =
  /^\.?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

/** A part of a name a person chose: one word, with at most a short number after it. */
const NAME_PART = /^(?:(?:[a-z]+|[A-Z]+|[A-Z][a-z]+)\d{0,4}|\d{1,4})$/;

/**
 * Whether an environment value reads as a host or resource name and not as a
 * generated secret: a domain name under a delegated top-level domain
 * (`acme.auth.us-east-1.amazoncognito.com`), or words and short numbers
 * joined by hyphens (`acme-prod-kv`). A UUID, a hex string and a label with a
 * random part (`acme-7f3a9c2e`) are not.
 */
function plausibleHostName(value: string): boolean {
  if (value.length > 253 || !HOST_NAME_SYNTAX.test(value)) return false;
  const labels = value.replace(/^\.|\.$/g, "").split(".");
  if (labels.length > 1 && isPublicTld(labels[labels.length - 1])) return true;
  return labels.every((label) =>
    label.split("-").every((part) => NAME_PART.test(part)),
  );
}

/** Key shapes with no lower-case letter: the parser's lower-cased host still holds the whole key. */
const UPPER_CASE_RULES = DEFAULT_RULES.filter((rule) => rule.upperCaseOnly);

interface HostScan {
  /** What is a secret: refused. */
  secrets: SentSecret[];
  /** The host holds something that may be a secret or a name: the person is asked. */
  unsure: boolean;
}

/**
 * Secret-shaped values in a host name, which leaves in the DNS
 * lookup and the `Host` header. Narrower than the path and query on the
 * environment's values: a host is often named after a setting (a bucket, a
 * resource, a model), so only a variable named like a credential counts
 * (`envCredentialsIn`), and only when its value does not itself read as a
 * host or resource name (`AZURE_KEY_VAULT_NAME`, `AWS_COGNITO_AUTH_DOMAIN`).
 * Such a value cannot be told from a password made of words, so it is
 * `unsure`. Compared in lower case, because that is how a host name is sent.
 */
function scanHost(
  url: URL,
  env: Readonly<Record<string, string | undefined>>,
  rawUrl?: string,
): HostScan {
  const host = url.hostname.toLowerCase();
  if (!host) return { secrets: [], unsure: false };
  const lowered = Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name, value?.toLowerCase()]),
  );
  const names = envCredentialsIn(host, lowered);
  const secret = names.filter((name) => !plausibleHostName(env[name] ?? ""));
  const known = knownValueMatcher(
    secretValuesFromEnv(
      Object.fromEntries(secret.map((name) => [name, lowered[name]])),
    ),
  );
  // A caller with only a URL object has no host as written: an upper-case-only
  // key is looked for in the upper-cased host. With a digit it is a key. Of
  // letters only it may be a word (`asiapacificcloudzone`), so it is unsure.
  const upper = host.toUpperCase();
  const shapes = scanText(upper, "outbound", {
    rules: UPPER_CASE_RULES,
    allowMarker: "",
  });
  const keys = shapes.filter((f) => /\d/.test(upper.slice(f.start, f.end)));
  return {
    secrets: [
      ...sentSecrets(`${rawUrl ? writtenHost(rawUrl) : ""}\n${host}`, known),
      ...keys.map((f) => ({ kind: f.kind, fingerprint: f.fingerprint })),
    ],
    unsure: secret.length < names.length || keys.length < shapes.length,
  };
}

/**
 * Secret-shaped values in the parts of the URL that are sent: the host name,
 * the path and the query. `rawUrl` is the URL as it was written, when the
 * caller has it, for the host's own case.
 */
export function secretsInUrl(
  url: URL,
  env: Readonly<Record<string, string | undefined>> = process.env,
  rawUrl?: string,
): SentSecret[] {
  return [
    ...scanHost(url, env, rawUrl).secrets,
    ...secretsInText(`${url.pathname}${url.search}`, env),
  ];
}

/** The rule kinds of `secretsInUrl`, each once. */
export function secretKindsInUrl(
  url: URL,
  env: Readonly<Record<string, string | undefined>> = process.env,
  rawUrl?: string,
): string[] {
  return kindsOf(secretsInUrl(url, env, rawUrl));
}

/**
 * Why a web search query the model wrote is not sent, or undefined. The text
 * is read by the person and the model: it names the tool and the kind of
 * secret, never the value, and says what to change.
 */
export function searchQuerySecretRefusal(
  toolName: string,
  query: unknown,
): string | undefined {
  if (typeof query !== "string") return undefined;
  const text = bothSpellings(query);
  // Key shapes, and the environment's values under the narrower rule for prose
  const names = envCredentialsIn(text, process.env);
  const kinds = [
    ...new Set(
      scanText(text, "outbound", { allowMarker: "" }).map((f) => f.kind),
    ),
    ...names.map((n) => `the value of the environment variable ${n}`),
  ];
  if (!kinds.length) return undefined;
  const ordinary = names.length
    ? " If that value is an ordinary word and not a secret, tell the person: they can turn off the Never send a secret in a web search or URL switch."
    : "";
  return `Refused: the query given to ${toolName} contains what looks like a credential (${kinds.join(", ")}). It was not sent. Remove the credential from the query and describe what you are looking for without its value.${ordinary}`;
}

/** The same for the URL given to a fetch tool, its query string included. */
export function fetchUrlSecretRefusal(
  toolName: string,
  rawUrl: unknown,
): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  const kinds = secretKindsInUrl(url, process.env, rawUrl);
  if (!kinds.length) return undefined;
  return `Refused: the URL given to ${toolName} contains what looks like a credential (${kinds.join(", ")}). It was not fetched. Remove the credential from the URL's host name, path and query string, or use a page that does not need it.`;
}

/** Throws, without quoting the value, when the URL carries a secret. */
export function assertNoSecretInUrl(
  url: URL,
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const kinds = secretKindsInUrl(url, env);
  if (kinds.length) {
    throw new Error(
      `Refused: the URL contains what looks like a credential (${kinds.join(", ")}). It was not fetched. Do not put secrets in a URL`,
    );
  }
}

const LONG_TOKEN = /[A-Za-z0-9+/_=%-]{64,}/g;

/**
 * Why a URL should be shown to the person even when fetching is otherwise
 * allowed: it carries a long high-entropy token (base64 or an encoded
 * payload), the shape of data being moved out. Ask-only: it never loosens.
 * Provenance (the URL appeared in a message or a tool result) is not used,
 * because the conversation is not reachable from the policy hook.
 */
export function urlReviewReason(
  rawUrl: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.username || url.password) return "credentials in the URL";
  if (secretKindsInUrl(url, env, rawUrl).length) {
    return "a credential-shaped value";
  }
  if (scanHost(url, env, rawUrl).unsure) {
    return "a host name that may hold a credential";
  }
  for (const token of `${url.pathname}${url.search}`.match(LONG_TOKEN) ?? []) {
    // Mixed case and digits: a slug or a hex digest is not a payload
    if (
      /[a-z]/.test(token) &&
      /[A-Z]/.test(token) &&
      /\d/.test(token) &&
      shannonEntropy(token) >= 4.2
    ) {
      return "a long encoded value";
    }
  }
  return undefined;
}

/**
 * A name that resolves to nothing here and is a single label (`wiki`,
 * `intranet`) or ends in a label that is not a delegated top-level domain
 * (`host.corp`, `nas.lan`).
 * Behind an HTTP proxy the proxy resolves names, so such a name may be an
 * internal host that this machine cannot see. Names under a real TLD that do
 * not resolve are not flagged: with DNS only available through the proxy,
 * that is every public name.
 */
export function isUnresolvedInternalName(
  hostname: string,
  addresses: readonly string[],
): boolean {
  if (addresses.length) return false;
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host || host.includes(":") || /^[\d.]+$/.test(host)) return false;
  const labels = host.split(".");
  // A single label is an internal name even when it is also a delegated
  // top-level domain (`wiki`, `app`, `dev`): a bare TLD names no web host in
  // practice (ICANN does not allow dotless domains, SSAC SAC053), so `wiki`
  // that does not resolve here is the intranet's `wiki` behind a proxy.
  if (labels.length === 1) return true;
  return !isPublicTld(labels[labels.length - 1]);
}

/** `classifyHost` plus the unresolved-internal-name rule (ask, never allow). */
export async function classifyFetchTarget(
  hostname: string,
): Promise<{ addresses: string[]; nonPublic: boolean }> {
  const { addresses, nonPublic } = await classifyHost(hostname);
  return {
    addresses,
    nonPublic: nonPublic || isUnresolvedInternalName(hostname, addresses),
  };
}

/** IPv4 carried in the low 32 bits of an IPv6 address (NAT64 64:ff9b::/96, IPv4-compatible ::/96). */
function embeddedIPv4(host: string): string | undefined {
  const m =
    /^(?:64:ff9b:(?:0:0:0:0:|:)|::|0:0:0:0:0:0:)(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(
      host,
    );
  if (!m) return undefined;
  if (m[1]) return m[1];
  const hi = parseInt(m[2], 16);
  const lo = parseInt(m[3], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

function isMetadataHost(raw: string): boolean {
  const host = canonicalHost(raw);
  if (hostInNetSet(host, "metadata")) return true;
  const v4 = embeddedIPv4(host);
  return v4 !== undefined && hostInNetSet(v4, "metadata");
}

/**
 * Why a fetch target is a cloud metadata service (`169.254.169.254`,
 * `fd00:ec2::254`, `100.100.100.200`, `metadata.google.internal`,
 * `metadata.goog`), by its name, an address it resolved to, or an IPv6 form
 * that carries the address. Undefined when it is not one.
 *
 * Refused at every level, IDGAF included, at the start URL and at every
 * redirect hop (plans/research/web-fetch-large-pages-and-policy.md, 8.6): no
 * person reads documentation from the metadata service, and it is the one
 * SSRF target that hands out credentials.
 */
export function cloudMetadataReason(
  hostname: string,
  addresses: readonly string[] = [],
): string | undefined {
  if (isMetadataHost(hostname)) return canonicalHost(hostname);
  const hit = addresses.find(isMetadataHost);
  return hit ? `${canonicalHost(hostname)} resolves to ${hit}` : undefined;
}

/** The refusal text for a cloud metadata target. Do not retry it: no setting allows it. */
export function cloudMetadataRefusal(where: string): string {
  return `Refused: ${where} is a cloud metadata service, which hands out credentials. It is never fetched, at any level. Do not retry it.`;
}
