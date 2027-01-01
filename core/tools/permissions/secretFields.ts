import { scanText } from "../../util/secretScan";
import { isSecretName } from "../../util/secretScan/secretNames";

/**
 * Whether the NAME of an argument or field says its value is a credential.
 * Display only: it decides what a person is shown, never what runs. Pure, so
 * the GUI bundles it.
 *
 * The rule: a name is split into words (at `_`, `-`, spaces, other
 * punctuation and at camelCase/PascalCase boundaries) and the LAST word, the
 * thing the value is, decides. `clientSecret`, `refresh_token` and
 * `SecretAccessKey` are secrets; `tokenCount`, `secretName`, `passwordPolicy`,
 * `author` and `secretary` are not.
 *
 * - A trailing word that only says how the value is written is skipped:
 *   `passwordConfirm`, `authorization_header`, `secretValue`, `password_hash`.
 * - A name ending in secret, password, passphrase, token, authorization,
 *   credential(s), cookie, auth, bearer, jwt, dsn, session and the like is a
 *   secret, fused (`apisecret`) or not.
 * - `token` after max, min, stop, eos, bos, pad, unk, sep, start, end or num
 *   is a setting. `tokens` is a count, unless it names access, refresh, auth,
 *   API, bearer, session, OAuth or ID tokens, or is just `tokens` with a
 *   value that is not a number.
 * - `key` is a secret unless the word before it says it is another kind of key
 *   (`sort_key`, `primaryKey`, `publicKey`, `cache_key`).
 * - A dotted name is secret when any of its parts is (`credentials.value`).
 * - A name written as an environment variable (`AWS_SECRET_ACCESS_KEY`) is
 *   also checked against the environment's list (`isSecretName`). `PWD`, the
 *   current directory, is not a secret.
 * - A name that is only `key`, `keys`, `pwd`, `auth`, `session(s)` or
 *   `cookie(s)` says too little: a key press, an object key, a session name
 *   or a working directory is what the person is approving. Its value is
 *   hidden only when the value itself looks like a credential.
 */

const GENERIC = new Set(
  "key keys pwd auth session sessions cookie cookies".split(" "),
);

const QUALIFIERS = new Set(
  (
    "value val string str plain plaintext raw b64 base64 encoded encrypted " +
    "hash confirm confirmation header data"
  ).split(" "),
);

const LAST_WORDS = new Set(
  (
    "pwd auth bearer jwt dsn cookie cookies creds cred session sessions " +
    "setcookie otp totp cvv mnemonic netrc"
  ).split(" "),
);

const SUFFIX =
  /(secrets?|passwords?|passwd|passphrase|passcode|apikeys?|secretkey|privatekey|accesskey|authkey|sshkey|signingkey|encryptionkey|masterkey|clientkey|authorization|credentials?)$/;

/** Words that make `session`, `cookies`... a number to set, not a value. */
const COUNT_WORDS = new Set(
  "max min num total count stop eos bos pad unk sep start end".split(" "),
);

const TOKEN_KINDS = /(access|refresh|auth|api|bearer|session|oauth|id)tokens$/;

/** What a `key` can be that is no credential. */
const PLAIN_KEYS = new Set(
  (
    "sort primary partition foreign unique public cache idempotency object " +
    "row map hot short shortcut press keyboard translation config setting " +
    "item group range index lookup dedupe routing message project issue " +
    "composite registry document field column metadata tag dictionary dict " +
    "order natural surrogate search query option tab arrow modifier join"
  ).split(" "),
);

/** `DB_PASS`-like: `pass` alone or after anything else is not one. */
const PASS_OWNERS = new Set(
  "db smtp mysql redis ftp ssh proxy root admin user email mail".split(" "),
);

function words(name: string): string[] {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((w) => w.toLowerCase().replace(/(?<=[a-z]{3})\d+$/, ""))
    .filter((w) => w && !/^\d+$/.test(w));
}

function isNumeric(value: unknown): boolean {
  return (
    typeof value === "number" ||
    (typeof value === "string" && /^\s*-?\d*(\.\d*)?\s*$/.test(value))
  );
}

/** The name's words, without the trailing ones that only say how it is written. */
function meaningfulWords(name: string): string[] {
  const all = words(name);
  while (all.length > 1 && QUALIFIERS.has(all[all.length - 1])) all.pop();
  return all;
}

/** The bare generic word a name is (`Key`, `session`), if it is one. */
export function genericSecretName(name: string): string | undefined {
  const all = meaningfulWords(name.slice(name.lastIndexOf(".") + 1));
  return all.length === 1 && GENERIC.has(all[0]) ? all[0] : undefined;
}

/**
 * Whether a value under a bare generic name is a credential by its own looks.
 * The shapes the shared masker knows are hidden wherever they are; this adds
 * opaque strings, and the forms particular to a name.
 */
export function looksLikeCredential(generic: string, value: string): boolean {
  const v = value.trim();
  if (!v || v.startsWith("\u00abmasked:")) return false;
  // `pwd` is a directory or a password
  if (generic === "pwd") return !/^[~.$%]|[\\/]/.test(v);
  if (scanText(v, "at-rest").length > 0) return true;
  if (/^(bearer|basic|token|digest)\s+\S{6,}/i.test(v)) return true;
  if (generic === "auth" && /^[^\s:/]+:[^\s/]{4,}$/.test(v)) return true;
  if (generic.startsWith("cookie") && /^[^\s=;]+=[^\s;]{4,}/.test(v)) {
    return true;
  }
  if (/\s/.test(v)) return false;
  // A session or cookie that is a UUID identifies a signed-in person
  if (/^(session|cookie|auth)/.test(generic) && /^[0-9a-f-]{32,}$/i.test(v)) {
    return true;
  }
  // Letters and digits run together, unbroken by what joins words and paths
  return v
    .split(/[\\/.:_\-,@|=?&#*]+/)
    .some(
      (part) => part.length >= 16 && /[a-z]/i.test(part) && /\d/.test(part),
    );
}

/**
 * `value` matters for a bare `tokens` and for a bare generic name. Without
 * one, the name alone is judged.
 */
export function isSecretFieldName(name: string, value?: unknown): boolean {
  if (!name || name === "PWD") return false;
  if (name.includes(".")) {
    return name.split(".").some((part) => isSecretFieldName(part, value));
  }
  if (/^[A-Z][A-Z0-9_]*$/.test(name) && isSecretName(name)) return true;

  if (/connection_?string$/.test(words(name).join("_"))) return true;
  const all = meaningfulWords(name);
  const last = all[all.length - 1];
  if (!last) return false;
  const prev = all[all.length - 2];
  if (prev === undefined && GENERIC.has(last)) {
    if (value === undefined) return true;
    return typeof value === "string" && looksLikeCredential(last, value);
  }
  const counted = all.slice(0, -1).some((w) => COUNT_WORDS.has(w));

  if (last.endsWith("tokens")) {
    if (TOKEN_KINDS.test(all.join(""))) return true;
    return all.length === 1 && value !== undefined && !isNumeric(value);
  }
  if (last.endsWith("token")) return !counted;
  if (last === "key" || last === "keys") {
    return prev === undefined || !PLAIN_KEYS.has(prev);
  }
  if (last === "pass") return prev !== undefined && PASS_OWNERS.has(prev);
  if (LAST_WORDS.has(last)) return !counted;
  return SUFFIX.test(last);
}

/** Headers whose value is a credential, for `["Authorization", "..."]` pairs. */
const SECRET_HEADER =
  /^(proxy-)?authorization$|^(set-)?cookie$|^x-(api-key|auth-token)$/i;

/** Fields of an object that say what its `value` is. */
const LABELS = ["name", "key", "header", "field"];
const VALUES = ["value", "values"];

/**
 * Which members of an object hold a secret. `{name: "Authorization",
 * value: ...}`, a header written as a record, hides `value` and shows the
 * label.
 */
export function secretMembers(
  members: readonly (readonly [string, unknown])[],
): boolean[] {
  const isRecordOfOne = members.some(([k]) => VALUES.includes(k));
  const label = isRecordOfOne
    ? members.find(([k, v]) => LABELS.includes(k) && typeof v === "string")
    : undefined;
  const labelled =
    !!label &&
    isSecretFieldName(
      label[1] as string,
      members.find(([k]) => VALUES.includes(k))?.[1],
    );
  return members.map(([name, value]) => {
    if (label && LABELS.includes(name)) return false;
    if (labelled && VALUES.includes(name)) return true;
    return isSecretFieldName(name, value);
  });
}

/**
 * Which items of a list hold a secret: the word after a flag that names one
 * (`["--token", "..."]`) and the second of a header pair
 * (`["Authorization", "..."]`).
 */
export function secretItems(items: readonly unknown[]): boolean[] {
  return items.map((item, i) => {
    const before = items[i - 1];
    if (typeof before !== "string") return false;
    if (items.length === 2 && i === 1 && SECRET_HEADER.test(before)) {
      return true;
    }
    const flag = /^--?([A-Za-z][\w-]*)$/.exec(before);
    return (
      !!flag &&
      isSecretFieldName(flag[1], item) &&
      !(typeof item === "string" && item.startsWith("-"))
    );
  });
}
