import { describe, expect, it } from "vitest";
import { maskJsonTextForDisplay } from "./displayJsonText";
import {
  MASKED_FIELD,
  maskCommandForDisplay,
  maskNamedForDisplay,
} from "./displayMask";
import { isSecretFieldName } from "./secretFields";

// Every value here is made up; "zq7" marks the ones that must never be shown

describe("isSecretFieldName", () => {
  const secret = [
    "password",
    "Password",
    "PASSWORD",
    "password2",
    "newPassword",
    "passwordConfirmation",
    "password_hash",
    "DBPassword",
    "db_pass",
    "MYSQL_PWD",
    "pwd",
    "passphrase",
    "secret",
    "clientSecret",
    "client_secret",
    "apisecret",
    "apiSecret",
    "SecretAccessKey",
    "aws_secret_access_key",
    "AWS_SECRET_ACCESS_KEY",
    "token",
    "refreshToken",
    "access_token",
    "IDToken",
    "GITHUB_TOKEN",
    "accessTokens",
    "refresh_tokens",
    "apiKey",
    "APIKey",
    "api_key",
    "apikey",
    "x-api-key",
    "privateKey",
    "private key",
    "ssh_key",
    "stripe_key",
    "key",
    "authorization",
    "Authorization",
    "proxy-authorization",
    "authorization_header",
    "auth",
    "bearer",
    "cookie",
    "cookies",
    "Set-Cookie",
    "credential",
    "credentials",
    "jwt",
    "dsn",
    "connectionString",
    "credentials.value",
    "db.password",
    "secretValue",
    "DATABASE_URL",
    "session",
  ];
  const shown = [
    "tokenCount",
    "token_count",
    "max_tokens",
    "maxTokens",
    "input_tokens",
    "cachedTokens",
    "totalTokens",
    "max_token",
    "stop_token",
    "eos_token",
    "tokenizer",
    "secretary",
    "secretName",
    "secret_path",
    "author",
    "authors",
    "passwordPolicy",
    "passwordPolicy.minLength",
    "password_file",
    "token_url",
    "session_id",
    "sessionId",
    "max_sessions",
    "sort_key",
    "primaryKey",
    "partition_key",
    "publicKey",
    "cache_key",
    "idempotencyKey",
    "keyboard",
    "monkey",
    "PWD",
    "path",
    "command",
    "continue_on_error",
    "aws_region",
    "name",
    "single_pass",
  ];

  it.each(secret)("hides %s", (name) => {
    expect(isSecretFieldName(name)).toBe(true);
  });

  it.each(shown)("shows %s", (name) => {
    expect(isSecretFieldName(name)).toBe(false);
  });

  it("reads a bare `tokens` by its value", () => {
    expect(isSecretFieldName("tokens", 4096)).toBe(false);
    expect(isSecretFieldName("tokens", "4096")).toBe(false);
    expect(isSecretFieldName("tokens", ["abc"])).toBe(true);
  });
});

/** Arguments, and what of them must not be shown. */
const HIDDEN: [string, unknown, string[]][] = [
  [
    "a header record",
    { headers: { Authorization: "Bearer zq7opaqueTok3n" } },
    ["zq7opaque"],
  ],
  ["a camelCase secret", { clientSecret: "zq7client" }, ["zq7client"]],
  ["a refresh token", { refreshToken: "zq7refresh" }, ["zq7refresh"]],
  ["an API secret", { apiSecret: "zq7apisec" }, ["zq7apisec"]],
  ["an AWS key", { SecretAccessKey: "zq7/K7MDENG+x" }, ["zq7/K7"]],
  ["Basic auth", { authorization: "Basic zq7dXNlcjpw" }, ["zq7dXN"]],
  ["a passphrase", { passphrase: "zq7 horse staple" }, ["zq7 horse"]],
  ["a number", { password: 98765431 }, ["98765431"]],
  ["a list", { password: ["zq7one", 11223344] }, ["zq7one", "11223344"]],
  [
    "a child of a secret",
    { credentials: { value: "zq7child", user: "zq7user" } },
    ["zq7child", "zq7user"],
  ],
  ["a deep child", { credentials: { a: [{ b: "zq7deep" }] } }, ["zq7deep"]],
  ["an env object", { env: { DB_PASSWORD: "zq7envpw" }, x: 1 }, ["zq7envpw"]],
  [
    "a name/value header",
    { headers: [{ name: "Authorization", value: "zq7hdr" }] },
    ["zq7hdr"],
  ],
  [
    "a key/value header",
    { headers: [{ key: "X-Api-Key", value: "zq7kv" }] },
    ["zq7kv"],
  ],
  ["a header pair", { headers: [["Cookie", "zq7pair"]] }, ["zq7pair"]],
  [
    "a header argument",
    { args: ["-H", "Authorization: Bearer zq7argv"] },
    ["zq7argv"],
  ],
  ["a flag and its value", { args: ["--token", "zq7flag"] }, ["zq7flag"]],
  ["a flag with =", { args: ["--token=zq7eq"] }, ["zq7eq"]],
  ["a camel flag", { args: ["--clientSecret=zq7camel"] }, ["zq7camel"]],
  ["an env string", { env: ["API_KEY=zq7envstr"] }, ["zq7envstr"]],
  [
    "a quoted env string",
    { command: 'refreshToken="zq7quoted value" npm test' },
    ["zq7quoted"],
  ],
  [
    "a URL with a password",
    { url: "postgres://me:zq7urlpw@db/x" },
    ["zq7urlpw"],
  ],
  [
    "a URL with a user only",
    { url: "https://zq7urltok@example.com/r.git" },
    ["zq7urltok"],
  ],
  [
    "a token in a query",
    { url: "https://example.com/?a=1&token=zq7query&b=2" },
    ["zq7query"],
  ],
  [
    "an api_key in a query",
    { url: "https://example.com/?api_key=zq7qkey" },
    ["zq7qkey"],
  ],
  [
    "curl -u",
    { command: "curl -u admin:zq7curlpw https://example.com" },
    ["zq7curlpw"],
  ],
  [
    "JSON inside a string",
    { body: '{"clientSecret": "zq7inner"}' },
    ["zq7inner"],
  ],
];

const SHOWN: unknown[] = [
  { tokenCount: 12, max_tokens: 4096, secretary: "Ada", author: "Ada" },
  { passwordPolicy: { minLength: 8 }, "passwordPolicy.minLength": 8 },
  { sort_key: "name", sessionId: "s-1", tokens: 100, secretName: "db" },
  { headers: [{ name: "Accept", value: "text/plain" }] },
  { args: ["--max-tokens", "100", "--verbose"] },
  { url: "https://example.com/?page=2", empty: "", none: null, password: "" },
];

describe("maskNamedForDisplay", () => {
  it.each(HIDDEN)("hides %s", (_what, args, secrets) => {
    const before = JSON.stringify(args);
    const shown = JSON.stringify(maskNamedForDisplay(args));
    for (const s of secrets) expect(shown).not.toContain(s);
    expect(JSON.stringify(args)).toBe(before);
    expect(maskNamedForDisplay(JSON.parse(shown))).toEqual(JSON.parse(shown));
  });

  it.each(SHOWN.map((v) => [JSON.stringify(v), v]))("shows %s", (_n, args) => {
    expect(maskNamedForDisplay(args)).toEqual(args);
    const text = JSON.stringify(args, null, 1);
    expect(maskJsonTextForDisplay(text)).toBe(text);
  });

  it("keeps the shape and the names under a secret", () => {
    expect(
      maskNamedForDisplay({ credentials: { id: 1, list: [7, true, null] } }),
    ).toEqual({
      credentials: { id: MASKED_FIELD, list: [MASKED_FIELD, true, null] },
    });
  });
});

describe("maskJsonTextForDisplay", () => {
  // The URL whose "@" has not arrived reads as a host and a port: left out
  const cut = HIDDEN.filter(([what]) => !what.startsWith("a URL with a"));

  it.each(cut)("hides %s in every prefix of its text", (_w, args, secrets) => {
    for (const text of [JSON.stringify(args), JSON.stringify(args, null, 2)]) {
      for (let end = 0; end <= text.length; end++) {
        const shown = maskJsonTextForDisplay(text.slice(0, end));
        for (const s of secrets) {
          expect(shown, text.slice(0, end)).not.toContain(s.slice(0, 3));
        }
      }
    }
  });

  it("changes only what it hides", () => {
    expect(
      maskJsonTextForDisplay(
        '{ "a" : 1,\n  "password" :  "x", "env": {"DB_PASSWORD": "hunter2sup',
      ),
    ).toBe(
      `{ "a" : 1,\n  "password" :  "${MASKED_FIELD}", "env": {"DB_PASSWORD": "${MASKED_FIELD}`,
    );
  });

  it("hides every occurrence of a repeated key", () => {
    const shown = maskJsonTextForDisplay(
      '{"password":"zq7first","password":"zq7second"}',
    );
    expect(shown).not.toContain("zq7");
  });

  it("hides in text that is not quite JSON", () => {
    for (const text of [
      "{'password': 'zq7single'}",
      "{password: zq7bare}",
      '{"password" "zq7nocolon"}',
      '{"a":1}{"password":"zq7twice"}',
      "password=zq7plain",
    ]) {
      expect(maskJsonTextForDisplay(text), text).not.toContain("zq7");
    }
  });

  it("does not throw on deep or stray input", () => {
    expect(() => maskJsonTextForDisplay("[".repeat(100_000))).not.toThrow();
    expect(maskJsonTextForDisplay('}{]:,"')).toBeDefined();
  });

  it("shows no more than the value view hides", () => {
    for (const [, args] of HIDDEN) {
      expect(JSON.parse(maskJsonTextForDisplay(JSON.stringify(args)))).toEqual(
        maskNamedForDisplay(args),
      );
    }
  });
});

describe("a command that is still arriving", () => {
  it.each([
    'API_KEY="zq7open',
    "API_KEY='zq7open",
    'tool --password "zq7open',
    "curl -H 'Authorization: Bearer zq7open",
  ])("hides %s", (command) => {
    expect(maskCommandForDisplay(command, { open: true })).not.toContain("zq7");
  });
});
