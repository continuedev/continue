import fs from "node:fs";

import {
  ConvertedSettings,
  findSettingsFiles,
  McpImportSource,
  McpImportSourceKind,
} from "../importClineMcp";

import { AdapterEnv, ImportAdapter, ImportIO, scanTool } from "./adapter";
import {
  claudeCodeAdapter,
  claudeDesktopAdapter,
  cursorAdapter,
  openCodeAdapter,
  vsCodeAdapter,
} from "./adapters";
import { convertNeutral } from "./convert";

/*
  Every place a server can be imported from, for the settings tab and for
  `continuous mcp import` alike. Cline and Roo Code keep one file per editor,
  so each file is a source; the other tools are one source each, read through
  their adapter with the tool's own precedence between its files.
*/

const TOOL_ADAPTERS: ImportAdapter[] = [
  claudeDesktopAdapter,
  claudeCodeAdapter,
  cursorAdapter,
  vsCodeAdapter,
  openCodeAdapter,
];

const diskIO: ImportIO = {
  exists: (p) => fs.existsSync(p),
  read: (p) => fs.readFileSync(p, "utf8"),
};

function convertTool(
  adapter: ImportAdapter,
  env: AdapterEnv,
  exists: ImportIO["exists"],
): NonNullable<McpImportSource["convert"]> {
  return (existingNames, readText): ConvertedSettings => {
    const scan = scanTool(adapter, env, { exists, read: readText });
    if (scan.status !== "found") {
      return { servers: [], skipped: [], error: "Could not read the file" };
    }
    const { servers, skipped } = convertNeutral(scan.servers, existingNames);
    for (const server of servers) {
      const from = scan.servers.find((s) => s.name === server.name)!;
      if (server.scope === "project") server.folderFile = server.sourcePath;
      // These tools try both transports, so none is written for them
      if (from.entry.url && !from.entry.type) {
        delete server.yaml.type;
        server.transportUnnamed = true;
      }
      if (scan.shadowed.some((s) => s.name === server.name)) {
        server.notes.push(
          "Another of this tool's files has a server of the same name, which is not used",
        );
      }
    }
    const error = scan.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    return { servers, skipped, ...(error ? { error } : {}) };
  };
}

export function discoverImportSources(
  env: AdapterEnv,
  io: ImportIO = diskIO,
): McpImportSource[] {
  const out: McpImportSource[] = [];
  for (const adapter of TOOL_ADAPTERS) {
    const files = [
      ...new Set(
        adapter
          .locate(env)
          .map((f) => f.path)
          .filter((p) => io.exists(p)),
      ),
    ];
    if (files.length === 0) continue;
    out.push({
      kind: adapter.id as McpImportSourceKind,
      label: adapter.label,
      path: files[0],
      files,
      convert: convertTool(adapter, env, io.exists),
    });
  }
  return [...out, ...findSettingsFiles(env, io.exists)];
}
