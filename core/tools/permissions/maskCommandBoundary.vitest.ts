import { describe, expect, it } from "vitest";
import { maskForAudit, maskText } from "./audit/mask";
import { maskJsonTextForDisplay } from "./displayJsonText";
import { maskCommandForDisplay } from "./displayMask";

// Every value here is made up; "zq7" marks the ones that must never be shown

const views = (command: string): [string, string][] => [
  ["card", maskCommandForDisplay(command)],
  ["open", maskCommandForDisplay(command, { open: true })],
  ["audit", maskForAudit(command, 4000).masked],
  [
    "json",
    JSON.parse(maskJsonTextForDisplay(JSON.stringify({ command }))).command,
  ],
];

/** Each command runs `rm -rf ~` (or `del`, `Remove-Item`), which must be shown */
const HIDDEN_COMMAND: [string, string][] = [
  // two quotes of one kind, around a separator
  ["flag ;", `echo "--password 'x" ; rm -rf ~ ; echo 'y'`],
  ["flag &&", `echo "--password 'x" && rm -rf ~ && echo 'y'`],
  ["flag ||", `echo "--password 'x" || rm -rf ~ || echo 'y'`],
  ["flag |", `echo "--password 'x" | rm -rf ~ | echo 'y'`],
  ["flag &", `echo "--password 'x" & rm -rf ~ & echo 'y'`],
  ["flag newline", `echo "--password 'x"\nrm -rf ~\necho 'y'`],
  ["double quotes", `echo '--password "x' ; rm -rf ~ ; echo "y"`],
  ["assign", `echo "TOKEN='x" ; rm -rf ~ ; echo 'y'`],
  ["assign double", `echo 'TOKEN="x' ; rm -rf ~ ; echo "y"`],
  ["json pair", `echo '"password": "x' ; rm -rf ~ ; echo '"'`],
  ["setx", `echo 'setx API_KEY "x' ; rm -rf ~ ; echo '"'`],
  ["ps env", `echo "$env:API_KEY='x" ; rm -rf ~ ; echo 'y'`],
  [
    "dotnet env",
    `echo "SetEnvironmentVariable('API_KEY', 'x" ; rm -rf ~ ; echo "')"`,
  ],
  // PowerShell: a backtick escapes, a backslash does not
  ["ps escaped quote", "echo \"`\"--password 'x\" ; rm -rf ~ ; echo 'y'"],
  ["ps doubled quote", `echo 'it''s --password "x' ; rm -rf ~ ; echo "y"`],
  ["ps backslash", `dir "C:\\" ; rm -rf ~ ; echo "--password x" 'y'`],
  // cmd: a single quote quotes nothing
  ["cmd &", `echo --password 'x & rm -rf ~ & rem '`],
  ["cmd assign", `set TOKEN='x & rm -rf ~ & rem '`],
  ["cmd caret", `echo ^"--password 'x" & rm -rf ~ & echo 'y'`],
  // command substitution runs inside double quotes
  ["substitution", `tool --password "$(rm -rf ~)"`],
  ["bare substitution", `tool --password $(rm -rf ~)`],
  ["backticks", 'tool --password "`rm -rf ~`"'],
  ["bare backticks", "tool --password `rm -rf ~`"],
  ["assign substitution", `API_KEY=$(rm -rf ~) ./run`],
  ["ps subexpression", `$env:API_KEY = "$(rm -rf ~)"`],
  // unquoted values that run into the next command
  ["header ;", `echo Cookie: a=1 ; rm -rf ~`],
  ["header no space", `echo Authorization: abc;rm -rf ~`],
  ["url password", `echo http://a:x;rm -rf ~ #@h`],
  ["curl user", `curl -u a:b;rm -rf ~`],
  ["query", `echo ?token=a;rm -rf ~`],
  ["private key header", `echo "-----BEGIN PRIVATE KEY-----" ; rm -rf ~`],
  ["private key lines", `echo -----BEGIN PRIVATE KEY-----\nrm -rf ~`],
  [
    "private key pair",
    `echo "-----BEGIN PRIVATE KEY-----" ; rm -rf ~ ; echo "-----END PRIVATE KEY-----"`,
  ],
];

describe("a mask never crosses a command separator", () => {
  it.each(HIDDEN_COMMAND)("%s", (_name, command) => {
    for (const [view, shown] of views(command)) {
      expect(shown, view).toContain("rm");
      expect(shown, view).toContain("-rf ~");
    }
  });

  it("still masks a later secret that a refused span had covered", () => {
    const command = `echo "--password 'x" ; tool --token zq7abc ; echo 'y'`;
    for (const [view, shown] of views(command)) {
      expect(shown, view).not.toContain("zq7");
      expect(shown, view).toContain("tool --token");
    }
  });

  it("masks the value up to the separator, and keeps the quotes", () => {
    expect(
      maskCommandForDisplay(`echo "--password 'zq7a" ; rm -rf ~ ; echo 'y'`),
    ).toBe(`echo "--password '«masked:secret-flag»" ; rm -rf ~ ; echo 'y'`);
    expect(maskCommandForDisplay(`curl -u ada:zq7a;rm -rf ~`)).toBe(
      `curl -u ada:«masked:url-password»;rm -rf ~`,
    );
  });
});

describe("a secret that holds a separator inside real quotes", () => {
  it.each([
    `tool --password "zq7a;zq7b&zq7c|zq7d" now`,
    `tool --password 'zq7a;zq7b' now`,
    `export DB_PASSWORD="zq7a && zq7b"`,
    `curl -H "Cookie: sid=zq7a; theme=zq7b" u`,
    `curl -H 'Cookie: sid=zq7a; theme=zq7b' u`,
    `{"password":"zq7a;zq7b&zq7c"}`,
    `tool --password "zq7a(zq7b)" now`,
  ])("is hidden whole: %s", (command) => {
    for (const [view, shown] of views(command)) {
      expect(shown, view).not.toContain("zq7");
    }
  });

  it("hides a whole private key, with real or escaped newlines", () => {
    const body = "zq7AAAAAAAAAAAAAAAAAAAAA";
    for (const nl of ["\n", "\r\n", "\\n", " "]) {
      const pem = `-----BEGIN RSA PRIVATE KEY-----${nl}${body}${nl}zq7=${nl}-----END RSA PRIVATE KEY-----`;
      expect(maskText(`echo "${pem}" > k; ls`).text).toBe(
        `echo "«masked:private-key»" > k; ls`,
      );
    }
  });

  it("hides a private key that was cut off", () => {
    const text = `-----BEGIN PRIVATE KEY-----\nzq7AAAAAAAAAAAAAAAAAAAAA\nzq7BBBBBBBBBBBBBBBBBBBBB`;
    expect(maskText(text).text).toBe("«masked:private-key»");
  });
});
