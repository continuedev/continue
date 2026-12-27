/**
 * `continuous mcp import [--from <tool>] [--name <server>]`: copy servers from
 * other tools' settings files into your own config.yaml, with the same readers,
 * safety check and secret rules as the editor's "Import from…". Everything is
 * listed first; nothing is written until you agree, and no imported tool is
 * offered to the model before you approve it.
 */

import * as fs from "node:fs";
import path from "node:path";

import {
  currentSettingsEnv,
  existingMcpServerNames,
  importMcpServers,
  previewImport,
  type McpImportPreviewServer,
  type McpImportSource,
} from "core/config/importClineMcp.js";
import { discoverImportSources } from "core/config/mcpImport/sources.js";
import { editConfigYamlFile } from "core/util/paths.js";
import * as YAML from "yaml";

import { env } from "../env.js";

import type { McpAddOptions, McpIo } from "./mcp.js";

function readConfig(file: string) {
  try {
    return (
      YAML.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) ?? {}
    );
  } catch {
    return undefined;
  }
}

function printServer(s: McpImportPreviewServer, io: McpIo) {
  if (s.status !== "new") {
    io.out(`  ${s.name}: not imported, ${s.detail ?? s.status}`);
    return;
  }
  io.out(`  ${s.name} (${s.transport ?? "transport unspecified"})`);
  io.out(`    ${s.launch}`);
  for (const m of s.moved) {
    io.out(`    ${m.where} is saved as \${{ secrets.${m.secretName} }}`);
  }
  if (s.references?.length) {
    io.out(`    Is given your stored secrets: ${s.references.join(", ")}`);
  }
  if (s.folderFile) {
    io.out(
      `    From a file in this folder (${s.folderFile}). Once imported it starts for every project.`,
    );
  }
  if (s.allowedToolCount) {
    io.out(`    ${s.allowedToolCount} tools set to run without asking`);
  }
  for (const w of [...(s.warnings ?? []), ...(s.notes ?? [])]) {
    io.out(`    Note: ${w}`);
  }
}

function printImported(
  r: {
    imported: string[];
    secretsStored: string[];
    secretsPending: string[];
    warnings: string[];
  },
  file: string,
  io: McpIo,
): void {
  io.out(`Imported ${r.imported.join(", ")} into ${file}.`);
  for (const s of r.secretsStored) {
    io.out(`  ${s} is stored in ~/.continuous/.env.`);
  }
  for (const s of r.secretsPending) {
    io.out(`  Set ${s} in ~/.continuous/.env before the server starts.`);
  }
  for (const w of r.warnings) io.out(`  ${w}`);
}

export async function mcpImportCommand(
  options: McpAddOptions,
  io: McpIo,
  sources?: McpImportSource[],
): Promise<number> {
  const continueDir = options.continueDir ?? env.continueHome;
  const file = options.configFile ?? path.join(continueDir, "config.yaml");
  if (options.scope === "project") {
    io.err(
      "Import saves to your own config.yaml. Leave out --scope, or use `mcp add --scope project`.",
    );
    return 2;
  }
  const found = (
    sources ??
    discoverImportSources({
      ...currentSettingsEnv(),
      cwd: options.projectDir ?? process.cwd(),
    })
  ).filter((s) => !options.from || s.kind === options.from);

  const taken = existingMcpServerNames(readConfig(file));
  const chosen: { source: McpImportSource; names: string[] }[] = [];
  const unpinned: string[] = [];
  for (const source of found) {
    const [preview] = previewImport([source], taken).sources;
    const servers = preview.servers.filter(
      (s) => !options.name || s.name === options.name,
    );
    if (servers.length === 0 && !preview.error) continue;
    io.out(`${source.label}: ${(source.files ?? [source.path]).join(", ")}`);
    if (preview.error) io.err(`  ${preview.error}`);
    for (const s of servers) printServer(s, io);
    const names = servers.filter((s) => s.status === "new").map((s) => s.name);
    if (names.length === 0) continue;
    chosen.push({ source, names });
    taken.push(...names);
    unpinned.push(
      ...servers
        .filter((s) => names.includes(s.name) && s.unpinned)
        .map((s) => s.name),
    );
  }

  const count = chosen.reduce((n, c) => n + c.names.length, 0);
  if (count === 0) {
    io.err(
      "There is nothing new to import. Use `mcp add` with a command, a URL or a JSON snippet.",
    );
    return 1;
  }
  if (options.dryRun) {
    io.out("Dry run: nothing was started and nothing was written.");
    return 0;
  }
  if (!readConfig(file)) {
    io.err(`Not imported: there is no config.yaml at ${file} that parses.`);
    return 1;
  }
  if (options.yesRun && unpinned.length) {
    io.err(
      `--yes-run is refused for a package that is not pinned to a version (${unpinned.join(", ")}). Pick others with --name, or answer the question in a terminal.`,
    );
    return 1;
  }
  const yes =
    options.yesRun ||
    (io.confirm
      ? await io.confirm(
          `Import ${count} server(s)? Each one starts the next time Continuous runs. [y/N] `,
        )
      : false);
  if (!yes) {
    io.err(
      "Nothing was imported. Answer y in a terminal, or pass --yes-run for pinned commands.",
    );
    return 1;
  }

  for (const { source, names } of chosen) {
    const r = await importMcpServers(
      {
        sourcePath: source.path,
        names,
        storeSecrets: true,
        storage: "env",
      },
      {
        // The terminal has no keychain: secrets go to ~/.continuous/.env
        ide: { readSecrets: async () => ({}), writeSecrets: async () => {} },
        continueDir,
        sources: [source],
        readConfig: () => readConfig(file),
        editConfig: (cb) => editConfigYamlFile(file, cb).ok,
      },
    );
    if (r.error) {
      io.err(`Not imported from ${source.label}: ${r.error}`);
      return 1;
    }
    printImported(r, file, io);
  }
  io.out(
    "Their tools are not offered to the model until you approve them: /mcp in a session.",
  );
  return 0;
}
