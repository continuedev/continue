import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setShowWholeCommandSource } from "./audit/commandBoundaries";
import { maskForAudit, maskText } from "./audit/mask";
import { maskCommandForDisplay } from "./displayMask";
import { setMaskSecretsSource } from "./maskSecrets";
import { builtinForPreset } from "./safetyDegrees";
import { builtinSwitchOff } from "./secretSwitch";

// Every value here is made up
const RM = `echo "--password 'x" ; rm -rf ~ ; echo 'y'`;

/** What origin/main (920e883643) shows on the card for each, byte for byte */
const AS_MAIN: [command: string, shown: string][] = [
  [
    "echo \"--password 'x\" ; rm -rf ~ ; echo 'y'",
    "echo \"--password '«masked:secret-flag»'y'",
  ],
  [
    "PGPASSWORD='ab&cdEFGH123' psql -h db",
    "PGPASSWORD='«masked:secret-variable»' psql -h db",
  ],
  [
    "mysql --password='&ssw0rdXYZ' -u root",
    "mysql --password='«masked:secret-variable»' -u root",
  ],
  [
    "curl -u 'admin:p&ssw0rd' https://x",
    "curl -u 'admin:«masked:url-password»' https://x",
  ],
  [
    "curl -H 'X-Api-Key: abc&def|ghi' https://x",
    "curl -H 'X-Api-Key: «masked:header»' https://x",
  ],
  [
    "echo Authorization: abc;rm -rf ~",
    "echo Authorization: «masked:header» -rf ~",
  ],
  [
    "psql 'postgres://admin:s3cr&tpw@db/prod'",
    "psql 'postgres://admin:«masked:url-password»@db/prod'",
  ],
  ["echo -----BEGIN PRIVATE KEY-----\nrm -rf ~", "echo «masked:private-key»"],
];

afterEach(() => {
  setShowWholeCommandSource(() => true);
  setMaskSecretsSource(() => true);
});

describe("show-whole-command", () => {
  it("is on by default: the command after a secret is shown", () => {
    expect(maskCommandForDisplay(RM)).toContain("rm -rf ~");
    expect(maskForAudit(RM, 4000).masked).toContain("rm -rf ~");
  });

  it.each(AS_MAIN)("off, masks as before: %s", (command, shown) => {
    setShowWholeCommandSource(() => false);
    expect(maskCommandForDisplay(command)).toBe(shown);
  });

  it("changes back and forth without a cached answer", () => {
    setShowWholeCommandSource(() => false);
    expect(maskForAudit(RM, 4000).masked).not.toContain("rm -rf");
    setShowWholeCommandSource(() => true);
    expect(maskForAudit(RM, 4000).masked).toContain("rm -rf");
  });

  it("masks a private key written on one line", () => {
    const body = "zq7".repeat(20);
    const key = `-----BEGIN PRIVATE KEY-----${body}-----END PRIVATE KEY-----`;
    expect(maskText(`printf '%s' '${key}' | base64`).text).toBe(
      "printf '%s' '«masked:private-key»' | base64",
    );
  });

  it("is read from permissions.yaml, and no preset sets it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mask-switch-"));
    const file = path.join(dir, "permissions.yaml");
    fs.writeFileSync(file, "builtin:\n  show-whole-command: off\n");
    expect(builtinSwitchOff("show-whole-command", file)).toBe(true);
    expect(builtinForPreset("idgaf")).not.toHaveProperty("show-whole-command");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("mask-secrets", () => {
  const command = `API_KEY=fake-token-value-for-tests npm test`;

  it("is on by default: a secret-named value is hidden", () => {
    expect(maskCommandForDisplay(command)).not.toContain(
      "fake-token-value-for-tests",
    );
  });

  it("off, the card shows the text as it is", () => {
    setMaskSecretsSource(() => false);
    expect(maskCommandForDisplay(command)).toBe(command);
    expect(maskText(command).text).toBe(command);
  });

  it("the IDGAF preset turns it off", () => {
    expect(builtinForPreset("idgaf")["mask-secrets"]).toBe(false);
    expect(builtinForPreset("idgaf")["scrub-secrets"]).toBe(false);
  });
});
