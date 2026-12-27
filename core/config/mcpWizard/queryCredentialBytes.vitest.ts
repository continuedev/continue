import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSecretFromEnvFile } from "../../util/secretsFile";

import { addMcpServerToUserConfig, planMcpServerEntry } from "./addMcpServer";
import { parseMcpPaste } from "./parseMcpPaste";
import {
  candidateForWebview,
  HeldValues,
  resolveHeld,
  scrubSecrets,
} from "./protocolHandlers";

/* A credential in a query string is stored and sent as it was pasted. */

const PASTED = "a%2Bb%20c%3d+d";
const URL_TEXT = `https://mcp.example.com/mcp?api_key=${PASTED}&region=eu`;

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-bytes-"));
  file = path.join(dir, "config.yaml");
  fs.writeFileSync(file, "name: c\nversion: 1.0.0\nschema: v1\n");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a credential in the address of an added server", () => {
  it("is stored byte for byte as typed, and the sent address is the pasted one", async () => {
    const result = await addMcpServerToUserConfig(
      { name: "s", transport: "http", url: URL_TEXT },
      {
        configPath: file,
        secrets: {
          ide: { readSecrets: async () => ({}), writeSecrets: async () => {} },
          storage: "env",
          continueDir: dir,
        },
      },
    );
    if (!result.ok) throw new Error(result.error);
    const name = result.secretsStored[0].name;
    const stored = readSecretFromEnvFile(dir, name);
    expect(stored).toBe(PASTED);
    const sent = (result.entry.url as string).replace(
      `\${{ secrets.${name} }}`,
      () => stored!,
    );
    expect(sent).toBe(URL_TEXT);
  });

  it("survives the trip through the form's held marker", () => {
    const held = new HeldValues();
    const [candidate] = parseMcpPaste(URL_TEXT).candidates;
    const shown = candidateForWebview(candidate, held).draft;
    expect(shown.url).not.toContain(PASTED);
    const { draft } = resolveHeld(shown, held);
    expect(draft.url).toBe(URL_TEXT);
    expect(planMcpServerEntry(draft).secrets.map((s) => s.value)).toEqual([
      PASTED,
    ]);
  });

  it("is masked for display in its decoded form too", () => {
    const held = new HeldValues();
    const [candidate] = parseMcpPaste(URL_TEXT).candidates;
    const { secrets } = resolveHeld(
      candidateForWebview(candidate, held).draft,
      held,
    );
    expect(scrubSecrets("bad key a+b c=+d", secrets)).toBe(
      "bad key «masked:value»",
    );
    expect(scrubSecrets(`GET ?api_key=${PASTED}`, secrets)).not.toContain(
      PASTED,
    );
  });
});
