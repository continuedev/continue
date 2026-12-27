import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import * as URI from "uri-js";
import * as YAML from "yaml";

import { ConfigYaml, DevEventName } from "@continuedev/config-yaml";
import * as JSONC from "comment-json";
import dotenv from "dotenv";

import { IdeType, SerializedContinueConfig } from "../";
import { defaultConfig } from "../config/default";
import Types from "../config/types";

import { writeFileAtomicSync } from "./atomicWrite";
import { hardenPrivateDirWindows } from "./privateFiles";
import {
  GLOBAL_DIR_NAME,
  LEGACY_GLOBAL_DIR_NAME,
  loadedFile,
  type LoadedDirName,
  type StatePathName,
} from "./productPaths";
import { editYamlText } from "./yamlEdit";

// A working-directory .env is never copied into this process. The core can be
// started with a workspace as its cwd (an editor launched from a project
// folder), and a repository file must not choose the global directory, the
// terminal environment mode, the shell or the audit setting (the CLI refuses
// it too, #425). Secrets come from the global folder's own .env through
// getContinueDotEnv, which parses without touching process.env.

export function setConfigFilePermissions(filePath: string): void {
  try {
    if (os.platform() !== "win32") {
      fs.chmodSync(filePath, 0o600);
    }
  } catch (error) {
    console.warn(`Failed to set permissions on ${filePath}:`, error);
  }
}

export { GLOBAL_DIR_NAME, LEGACY_GLOBAL_DIR_NAME };

/**
 * What a first start copies from ~/.continue: everything but what is rebuilt
 * on its own (the index, logs, dev data, downloaded tools and the compiled
 * config.ts). Of the index folder only globalContext.json is kept: it holds
 * the selected config, models and other choices, not index data.
 */
const NOT_COPIED_FROM_LEGACY_DIR = new Set([
  "index",
  "logs",
  "dev_data",
  ".utils",
  "node_modules",
  "out",
]);
const KEPT_FROM_LEGACY_INDEX = "globalContext.json";

function copiedFromLegacyDir(legacyDir: string, source: string): boolean {
  const relative = path.relative(legacyDir, source);
  if (relative === "") return true;
  const [top, ...rest] = relative.split(path.sep);
  if (top === "index") {
    return (
      rest.length === 0 ||
      (rest.length === 1 && rest[0] === KEPT_FROM_LEGACY_INDEX)
    );
  }
  return !NOT_COPIED_FROM_LEGACY_DIR.has(top);
}

/**
 * The copied globalContext.json names files by path or file URI (the selected
 * config, for one). Point those in the old folder at the same file in the new
 * one, so the choices still match.
 */
/**
 * Replace `from` with `to` only when it is the whole path: the next character
 * is a separator, a closing quote, or the end of the string. A longer name
 * that merely starts the same way (`.continue-work`) is left alone.
 */
export function replacePathPrefix(
  text: string,
  from: string,
  to: string,
): string {
  if (!from) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf(from, i);
    if (at === -1) {
      out += text.slice(i);
      break;
    }
    const next = text[at + from.length];
    const boundary =
      next === undefined || next === "/" || next === "\\" || next === '"';
    out += text.slice(i, at);
    out += boundary ? to : from;
    i = at + from.length;
  }
  return out;
}

function repointGlobalContext(file: string, legacyDir: string, dir: string) {
  if (!fs.existsSync(file)) return;
  const forms = (p: string) => {
    const slashed = p.replace(/\\/g, "/");
    const uri = slashed.startsWith("/")
      ? `file://${slashed}`
      : `file:///${slashed}`;
    const encoded = encodeURI(uri);
    // VS Code writes a Windows drive as file:///c%3A/...
    const vscodeUri = encoded.replace(
      /^file:\/\/\/([A-Za-z]):/,
      (_, drive: string) => `file:///${drive.toLowerCase()}%3A`,
    );
    return [JSON.stringify(p).slice(1, -1), slashed, uri, encoded, vscodeUri];
  };
  const from = forms(legacyDir);
  const to = forms(dir);
  let text = fs.readFileSync(file, "utf8");
  from.forEach((f, i) => {
    text = replacePathPrefix(text, f, to[i]);
  });
  fs.writeFileSync(file, text);
}

/** Drop leftover `~/.continuous.partial-<pid>` folders from a copy that crashed. */
function removeStalePartialCopies(dir: string) {
  const parent = path.dirname(dir);
  const prefix = `${path.basename(dir)}.partial-`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    fs.rmSync(path.join(parent, name), { recursive: true, force: true });
  }
}

/**
 * Copy ~/.continue to ~/.continuous when only the old one exists. The copy
 * goes to a temporary folder first and is renamed into place, so a failed
 * copy leaves no half-made ~/.continuous. The old folder is not changed: the
 * Continue extension and its CLI keep using it. Returns the folder to use.
 */
export function migrateLegacyGlobalDir(legacyDir: string, dir: string): string {
  removeStalePartialCopies(dir);
  if (fs.existsSync(dir) || !fs.existsSync(legacyDir)) return dir;
  const partial = `${dir}.partial-${process.pid}`;
  try {
    // Windows: harden the folder before anything is copied into it (X15e); the
    // rename keeps its access list. Elsewhere cpSync makes it, with the mode of
    // the old folder.
    if (process.platform === "win32") {
      fs.mkdirSync(partial);
      hardenPrivateDirWindows(partial);
    }
    fs.cpSync(legacyDir, partial, {
      recursive: true,
      // Copy the file a symlink points at. Leaving the link would keep
      // config and secrets pointing at the old folder.
      dereference: true,
      filter: (source) => copiedFromLegacyDir(legacyDir, source),
    });
    repointGlobalContext(
      path.join(partial, "index", KEPT_FROM_LEGACY_INDEX),
      legacyDir,
      dir,
    );
    fs.renameSync(partial, dir);
    return dir;
  } catch (error) {
    console.warn(`Could not copy ${legacyDir} to ${dir}`, error);
    fs.rmSync(partial, { recursive: true, force: true });
    // Another window may have made it in the meantime
    return fs.existsSync(dir) ? dir : legacyDir;
  }
}

const CONTINUE_GLOBAL_DIR = (() => {
  const configPath =
    process.env.CONTINUOUS_GLOBAL_DIR || process.env.CONTINUE_GLOBAL_DIR;
  if (configPath) {
    // Convert relative path to absolute paths based on current working directory
    return path.isAbsolute(configPath)
      ? configPath
      : path.resolve(process.cwd(), configPath);
  }
  return migrateLegacyGlobalDir(
    path.join(os.homedir(), LEGACY_GLOBAL_DIR_NAME),
    path.join(os.homedir(), GLOBAL_DIR_NAME),
  );
})();

// export const DEFAULT_CONFIG_TS_CONTENTS = `import { Config } from "./types"\n\nexport function modifyConfig(config: Config): Config {
//   return config;
// }`;

export const DEFAULT_CONFIG_TS_CONTENTS = `export function modifyConfig(config: Config): Config {
  return config;
}`;

export function getChromiumPath(): string {
  return path.join(getContinueUtilsPath(), ".chromium-browser-snapshots");
}

export function getContinueUtilsPath(): string {
  const utilsPath = path.join(getContinueGlobalPath(), ".utils");
  if (!fs.existsSync(utilsPath)) {
    fs.mkdirSync(utilsPath);
  }
  return utilsPath;
}

export function getGlobalContinueIgnorePath(): string {
  const ignorePath = path.join(
    getContinueGlobalPath(),
    loadedFile(".continuousignore"),
  );
  if (!fs.existsSync(ignorePath)) {
    // A folder copied from ~/.continue has the file under its old name
    const legacy = path.join(
      getContinueGlobalPath(),
      loadedFile(".continueignore"),
    );
    fs.writeFileSync(
      ignorePath,
      fs.existsSync(legacy) ? fs.readFileSync(legacy) : "",
    );
  }
  return ignorePath;
}

/** The global folder's path, without creating it. */
export function getGlobalDirPath(): string {
  return CONTINUE_GLOBAL_DIR;
}

export function getContinueGlobalPath(): string {
  // ~/.continuous, or CONTINUOUS_GLOBAL_DIR
  const continuePath = CONTINUE_GLOBAL_DIR;
  if (!fs.existsSync(continuePath)) {
    // recursive: no EEXIST when another process makes it first
    fs.mkdirSync(continuePath, { recursive: true });
    // Windows: a new global folder gets an ACL of its own (X15e). One outside
    // the user profile would otherwise inherit whatever its parent grants.
    hardenPrivateDirWindows(continuePath);
  }
  return continuePath;
}

export function getSessionsFolderPath(): string {
  const sessionsPath = path.join(getContinueGlobalPath(), "sessions");
  if (!fs.existsSync(sessionsPath)) {
    fs.mkdirSync(sessionsPath, { mode: 0o700 });
    hardenPrivateDirWindows(sessionsPath);
  }
  return sessionsPath;
}

export function getIndexFolderPath(): string {
  const indexPath = path.join(getContinueGlobalPath(), "index");
  if (!fs.existsSync(indexPath)) {
    fs.mkdirSync(indexPath);
  }
  return indexPath;
}

export function getGlobalContextFilePath(): string {
  return path.join(getIndexFolderPath(), "globalContext.json");
}

export function getSharedConfigFilePath(): string {
  return path.join(getContinueGlobalPath(), loadedFile("sharedConfig.json"));
}

export function getSessionFilePath(sessionId: string): string {
  return path.join(getSessionsFolderPath(), `${sessionId}.json`);
}

/** The append-only log of a session (STOR6); see core/util/sessionLog.ts. */
export function getSessionLogFilePath(sessionId: string): string {
  return path.join(getSessionsFolderPath(), `${sessionId}.jsonl`);
}

/** The folder of a session's own files (blobs): `sessions/<id>/`. */
export function getSessionDataFolderPath(sessionId: string): string {
  return path.join(getSessionsFolderPath(), sessionId);
}

/** Large strings of a session stored by hash (STOR7): `sessions/<id>/blobs/`. */
export function getSessionBlobFolderPath(sessionId: string): string {
  return path.join(getSessionDataFolderPath(sessionId), "blobs");
}

export function getSessionsListPath(): string {
  const filepath = path.join(getSessionsFolderPath(), "sessions.json");
  if (!fs.existsSync(filepath)) {
    fs.writeFileSync(filepath, JSON.stringify([]));
  }
  return filepath;
}

export function getConfigJsonPath(): string {
  const p = path.join(getContinueGlobalPath(), loadedFile("config.json"));
  return p;
}

export function getConfigYamlPath(ideType?: IdeType): string {
  const p = path.join(getContinueGlobalPath(), loadedFile("config.yaml"));
  const exists = fs.existsSync(p);
  const isEmpty = exists && fs.readFileSync(p, "utf8").trim() === "";
  const needsCreation = !exists && !fs.existsSync(getConfigJsonPath());

  if (needsCreation || isEmpty) {
    fs.writeFileSync(p, YAML.stringify(defaultConfig));
    setConfigFilePermissions(p);
  }
  return p;
}

export function getPrimaryConfigFilePath(): string {
  const configYamlPath = getConfigYamlPath();
  if (fs.existsSync(configYamlPath)) {
    return configYamlPath;
  }
  return getConfigJsonPath();
}

export function getConfigTsPath(): string {
  const p = path.join(getContinueGlobalPath(), loadedFile("config.ts"));
  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, DEFAULT_CONFIG_TS_CONTENTS);
  }

  const typesPath = path.join(getContinueGlobalPath(), "types");
  if (!fs.existsSync(typesPath)) {
    fs.mkdirSync(typesPath);
  }
  const corePath = path.join(typesPath, "core");
  if (!fs.existsSync(corePath)) {
    fs.mkdirSync(corePath);
  }
  const packageJsonPath = path.join(getContinueGlobalPath(), "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    fs.writeFileSync(
      packageJsonPath,
      JSON.stringify({
        name: "continuous-config",
        version: "1.0.0",
        description: "My Continuous Configuration",
        main: "config.js",
      }),
    );
  }

  fs.writeFileSync(path.join(corePath, "index.d.ts"), Types);
  return p;
}

export function getConfigJsPath(): string {
  // Do not create automatically
  return path.join(getContinueGlobalPath(), "out", "config.js");
}

export function getTsConfigPath(): string {
  const tsConfigPath = path.join(getContinueGlobalPath(), "tsconfig.json");
  if (!fs.existsSync(tsConfigPath)) {
    fs.writeFileSync(
      tsConfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            useDefineForClassFields: true,
            lib: ["DOM", "DOM.Iterable", "ESNext"],
            allowJs: true,
            skipLibCheck: true,
            esModuleInterop: false,
            allowSyntheticDefaultImports: true,
            strict: true,
            forceConsistentCasingInFileNames: true,
            module: "System",
            moduleResolution: "Node",
            noEmit: false,
            noEmitOnError: false,
            outFile: "./out/config.js",
            typeRoots: ["./node_modules/@types", "./types"],
          },
          include: ["./config.ts"],
        },
        null,
        2,
      ),
    );
  }
  return tsConfigPath;
}

export function getContinueRcPath(): string {
  // Disable indexing of the config folder to prevent infinite loops
  const continuercPath = path.join(
    getContinueGlobalPath(),
    ".continuousrc.json",
  );
  if (!fs.existsSync(continuercPath)) {
    fs.writeFileSync(
      continuercPath,
      JSON.stringify(
        {
          disableIndexing: true,
        },
        null,
        2,
      ),
    );
  }
  return continuercPath;
}

function getDevDataPath(): string {
  const sPath = path.join(getContinueGlobalPath(), "dev_data");
  if (!fs.existsSync(sPath)) {
    fs.mkdirSync(sPath, { mode: 0o700 });
    hardenPrivateDirWindows(sPath);
  }
  return sPath;
}

export function getDevDataSqlitePath(): string {
  return path.join(getDevDataPath(), "devdata.sqlite");
}

export function getDevDataFilePath(
  eventName: DevEventName,
  schema: string,
): string {
  const versionPath = path.join(getDevDataPath(), schema);
  if (!fs.existsSync(versionPath)) {
    fs.mkdirSync(versionPath, { mode: 0o700 });
    hardenPrivateDirWindows(versionPath);
  }
  return path.join(versionPath, `${String(eventName)}.jsonl`);
}

function editConfigJson(
  callback: (config: SerializedContinueConfig) => SerializedContinueConfig,
): void {
  const config = fs.readFileSync(getConfigJsonPath(), "utf8");
  let configJson = JSONC.parse(config);
  // Check if it's an object
  if (typeof configJson === "object" && configJson !== null) {
    configJson = callback(configJson as any) as any;
    fs.writeFileSync(getConfigJsonPath(), JSONC.stringify(configJson, null, 2));
  } else {
    console.warn("config.json is not a valid object");
  }
}

/**
 * The config file GUI edits go to: the selected config, when it is a local
 * YAML file other than the main config.yaml. `undefined` means the main
 * config (config.yaml, or config.json for older setups); `null` means the
 * selected config cannot be edited here (e.g. a file on a remote host), so
 * edits are refused rather than written to a config the user is not using.
 */
let selectedConfigFile: string | null | undefined = undefined;

/**
 * Called when the selected config changes. `uri` is the selected profile's
 * file, or undefined for the main config.
 */
export function setSelectedConfigFile(uri: string | undefined): void {
  if (!uri) {
    selectedConfigFile = undefined;
    return;
  }
  if (!uri.startsWith("file://")) {
    selectedConfigFile = null;
    return;
  }
  try {
    selectedConfigFile = fileURLToPath(uri);
  } catch {
    selectedConfigFile = null;
  }
}

/**
 * The YAML file that GUI edits change, or undefined when there is none
 * (a config.json setup, or a selected config that is not a local file).
 */
export function getEditableConfigYamlPath(): string | undefined {
  if (selectedConfigFile === null) return undefined;
  if (selectedConfigFile !== undefined) {
    return fs.existsSync(selectedConfigFile) ? selectedConfigFile : undefined;
  }
  const p = getConfigYamlPath();
  return fs.existsSync(p) ? p : undefined;
}

/** Where an edit goes: the selected config (default) or the main config. */
export type ConfigEditTarget = "selected" | "main";

/** What an edit of a config file did. A failed edit never throws and never passes as a success. */
export type ConfigEditResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: string; cause?: unknown };

function editConfigYaml(
  callback: (config: ConfigYaml) => ConfigYaml,
  configPath: string,
): ConfigEditResult {
  let source: string;
  try {
    source = fs.readFileSync(configPath, "utf8");
  } catch (e) {
    const error = `Could not read ${path.basename(configPath)}: ${errorText(e)}`;
    console.warn(error);
    return { ok: false, error, cause: e };
  }
  // Edit the parsed document so comments and key order survive. The old
  // parse -> stringify round trip dropped every comment on each GUI save.
  const { text, error } = editYamlText<ConfigYaml>(source, callback);
  if (error) {
    console.warn(`Not editing ${path.basename(configPath)}: ${error}`);
    return {
      ok: false,
      error: `Not editing ${path.basename(configPath)}: ${error}`,
    };
  }
  if (text === undefined) return { ok: true, changed: false }; // nothing changed, skip the write

  // Keep one copy from before the first GUI edit, for users who version the file.
  // Only for files in ~/.continuous: a .bak next to a workspace config would
  // end up in the user's repository.
  const backupPath = `${configPath}.bak`;
  const rel = path.relative(getContinueGlobalPath(), configPath);
  const inGlobalDir = !rel.startsWith("..") && !path.isAbsolute(rel);
  if (inGlobalDir && !fs.existsSync(backupPath)) {
    try {
      fs.writeFileSync(backupPath, source);
      setConfigFilePermissions(backupPath);
    } catch (e) {
      console.warn(`Could not write ${backupPath}:`, e);
    }
  }
  try {
    writeFileAtomically(configPath, text);
  } catch (e) {
    return {
      ok: false,
      error: `Could not write ${path.basename(configPath)}: ${errorText(e)}`,
      cause: e,
    };
  }
  return { ok: true, changed: true };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Edit one config.yaml and say whether it worked, for callers that must not
 * claim a save that did not happen (the Permissions page, `continuous
 * permissions`). The file must exist.
 */
export function editConfigYamlFile(
  file: string,
  callback: (config: ConfigYaml) => ConfigYaml,
): ConfigEditResult {
  return editConfigYaml(callback, file);
}

/** Put back the exact text of a config file (undo). Never throws. */
export function restoreConfigFileText(
  file: string,
  text: string,
): ConfigEditResult {
  try {
    writeFileAtomically(file, text);
    return { ok: true, changed: true };
  } catch (e) {
    return {
      ok: false,
      error: `Could not write ${path.basename(file)}: ${errorText(e)}`,
    };
  }
}

/**
 * Write via a temp file and rename, so a crash mid-write cannot leave a
 * truncated config.yaml. A symlinked config (common with dotfiles repos) is
 * written through to its real target, so the link survives.
 */
function writeFileAtomically(filePath: string, text: string): void {
  // Windows refuses to replace a file another process has open (an editor,
  // antivirus or indexer). Losing the user's edit is worse than a non-atomic
  // write, so the helper falls back to writing in place after its retries.
  writeFileAtomicSync(
    filePath,
    text,
    os.platform() === "win32" ? {} : { mode: 0o600 },
  );
}

/**
 * Edit the config file. Returns what happened so a caller that must not claim
 * a save that failed can say so; the callers that did not look still work.
 * `undefined` means there was no YAML file to edit.
 */
export function editConfigFile(
  configJsonCallback: (
    config: SerializedContinueConfig,
  ) => SerializedContinueConfig,
  configYamlCallback: (config: ConfigYaml) => ConfigYaml,
  target: ConfigEditTarget = "selected",
): ConfigEditResult | undefined {
  const done = (r: ConfigEditResult): ConfigEditResult => {
    // A file that cannot be read or written throws, as it always did; the
    // result carries the same failure for callers that ask for it instead
    if (!r.ok && r.cause !== undefined) throw r.cause;
    return r;
  };
  if (target === "selected" && selectedConfigFile !== undefined) {
    const file = getEditableConfigYamlPath();
    return file ? done(editConfigYaml(configYamlCallback, file)) : undefined;
  }
  const yamlPath = getConfigYamlPath();
  if (fs.existsSync(yamlPath)) {
    return done(editConfigYaml(configYamlCallback, yamlPath));
  } else if (fs.existsSync(getConfigJsonPath())) {
    editConfigJson(configJsonCallback);
  }
  return undefined;
}

function getMigrationsFolderPath(): string {
  const migrationsPath = path.join(getContinueGlobalPath(), ".migrations");
  if (!fs.existsSync(migrationsPath)) {
    fs.mkdirSync(migrationsPath);
  }
  return migrationsPath;
}

export async function migrate(
  id: string,
  callback: () => void | Promise<void>,
  onAlreadyComplete?: () => void,
) {
  if (process.env.NODE_ENV === "test") {
    return await Promise.resolve(callback());
  }

  const migrationsPath = getMigrationsFolderPath();
  const migrationPath = path.join(migrationsPath, id);

  if (!fs.existsSync(migrationPath)) {
    try {
      console.log(`Running migration: ${id}`);

      fs.writeFileSync(migrationPath, "");
      await Promise.resolve(callback());
    } catch (e) {
      console.warn(`Migration ${id} failed`, e);
    }
  } else if (onAlreadyComplete) {
    onAlreadyComplete();
  }
}

export function getIndexSqlitePath(): string {
  return path.join(getIndexFolderPath(), "index.sqlite");
}

export function getLanceDbPath(): string {
  return path.join(getIndexFolderPath(), "lancedb");
}

export function getTabAutocompleteCacheSqlitePath(): string {
  return path.join(getIndexFolderPath(), "autocompleteCache.sqlite");
}

export function getDocsSqlitePath(): string {
  return path.join(getIndexFolderPath(), "docs.sqlite");
}

export function getRemoteConfigsFolderPath(): string {
  const dir = path.join(getContinueGlobalPath(), ".configs");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir);
  }
  return dir;
}

export function getPathToRemoteConfig(remoteConfigServerUrl: string): string {
  let url: URL | undefined = undefined;
  try {
    url =
      typeof remoteConfigServerUrl !== "string" || remoteConfigServerUrl === ""
        ? undefined
        : new URL(remoteConfigServerUrl);
  } catch (e) {}
  const dir = path.join(getRemoteConfigsFolderPath(), url?.hostname ?? "None");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir);
  }
  return dir;
}

export function getConfigJsonPathForRemote(
  remoteConfigServerUrl: string,
): string {
  return path.join(getPathToRemoteConfig(remoteConfigServerUrl), "config.json");
}

export function getConfigJsPathForRemote(
  remoteConfigServerUrl: string,
): string {
  return path.join(getPathToRemoteConfig(remoteConfigServerUrl), "config.js");
}

export function getContinueDotEnv(): { [key: string]: string } {
  const filepath = path.join(getContinueGlobalPath(), loadedFile(".env"));
  if (fs.existsSync(filepath)) {
    return dotenv.parse(fs.readFileSync(filepath));
  }
  return {};
}

export function getLogsDirPath(): string {
  const logsPath = path.join(getContinueGlobalPath(), "logs");
  if (!fs.existsSync(logsPath)) {
    fs.mkdirSync(logsPath, { mode: 0o700 });
    hardenPrivateDirWindows(logsPath);
  }
  return logsPath;
}

export function getCoreLogsPath(): string {
  return path.join(getLogsDirPath(), "core.log");
}

export function getPromptLogsPath(): string {
  return path.join(getLogsDirPath(), "prompt.log");
}

export function getGlobalFolderWithName(
  name: LoadedDirName | StatePathName,
): string {
  return path.join(getContinueGlobalPath(), name);
}

export function getGlobalPromptsPath(): string {
  return getGlobalFolderWithName("prompts");
}

export function readAllGlobalPromptFiles(
  folderPath: string = getGlobalPromptsPath(),
): { path: string; content: string }[] {
  if (!fs.existsSync(folderPath)) {
    return [];
  }
  const files = fs.readdirSync(folderPath);
  const promptFiles: { path: string; content: string }[] = [];
  files.forEach((file) => {
    const filepath = path.join(folderPath, file);
    const stats = fs.statSync(filepath);

    if (stats.isDirectory()) {
      const nestedPromptFiles = readAllGlobalPromptFiles(filepath);
      promptFiles.push(...nestedPromptFiles);
    } else if (file.endsWith(".prompt")) {
      const content = fs.readFileSync(filepath, "utf8");
      promptFiles.push({ path: filepath, content });
    }
  });

  return promptFiles;
}

export function getRepoMapFilePath(): string {
  return path.join(getContinueUtilsPath(), "repo_map.txt");
}

export function getEsbuildBinaryPath(): string {
  return path.join(getContinueUtilsPath(), "esbuild");
}

export function migrateV1DevDataFiles() {
  const devDataPath = getDevDataPath();
  function moveToV1FolderIfExists(
    oldFileName: string,
    newFileName: DevEventName,
  ) {
    const oldFilePath = path.join(devDataPath, `${oldFileName}.jsonl`);
    if (fs.existsSync(oldFilePath)) {
      const newFilePath = getDevDataFilePath(newFileName, "0.1.0");
      if (!fs.existsSync(newFilePath)) {
        fs.copyFileSync(oldFilePath, newFilePath);
        fs.unlinkSync(oldFilePath);
      }
    }
  }
  moveToV1FolderIfExists("tokens_generated", "tokensGenerated");
  moveToV1FolderIfExists("chat", "chatFeedback");
  moveToV1FolderIfExists("quickEdit", "quickEdit");
  moveToV1FolderIfExists("autocomplete", "autocomplete");
}

export function getLocalEnvironmentDotFilePath(): string {
  return path.join(getContinueGlobalPath(), ".local");
}

export function getStagingEnvironmentDotFilePath(): string {
  return path.join(getContinueGlobalPath(), ".staging");
}

export function getDiffsDirectoryPath(): string {
  const diffsPath = path.join(getContinueGlobalPath(), ".diffs"); // .replace(/^C:/, "c:"); ??
  if (!fs.existsSync(diffsPath)) {
    fs.mkdirSync(diffsPath, {
      recursive: true,
    });
  }
  return diffsPath;
}

export const isFileWithinFolder = (
  fileUri: string,
  folderPath: string,
): boolean => {
  try {
    if (!fileUri || !folderPath) {
      return false;
    }

    const fileUriParsed = URI.parse(fileUri);
    const fileScheme = fileUriParsed.scheme || "file";
    let filePath = fileUriParsed.path || "";
    filePath = decodeURIComponent(filePath);

    let folderWithScheme = folderPath;
    if (!folderPath.includes("://")) {
      folderWithScheme = `${fileScheme}://${folderPath.startsWith("/") ? "" : "/"}${folderPath}`;
    }
    const folderUriParsed = URI.parse(folderWithScheme);

    let folderPathClean = folderUriParsed.path || "";
    folderPathClean = decodeURIComponent(folderPathClean);

    filePath = filePath.replace(/\/$/, "");
    folderPathClean = folderPathClean.replace(/\/$/, "");

    return (
      filePath === folderPathClean || filePath.startsWith(`${folderPathClean}/`)
    );
  } catch (error) {
    console.error("Error in isFileWithinFolder:", error);
    return false;
  }
};
