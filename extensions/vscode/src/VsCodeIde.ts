// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as child_process from "node:child_process";
import { exec } from "node:child_process";
import * as fs from "node:fs";

import type { Range } from "core";
import {
  defaultSearchIgnoreGlobs,
  defaultSearchIgnorePatterns,
} from "core/indexing/ignore";
import { EXTENSION_NAME } from "core/util/constants";
import {
  GREP_SEARCH_TIMEOUT_MARKER,
  GREP_SEARCH_TIMEOUT_MS,
  hasGrepSearchTimeoutMarker,
} from "core/util/grepSearch";
import { isLiteralQuery } from "core/util/regexValidator";
import * as URI from "uri-js";
import * as vscode from "vscode";

import {
  executeGotoProvider,
  executeSignatureHelpProvider,
  executeSymbolProvider,
} from "./autocomplete/lsp";
import type { Repository } from "./otherExtensions/git";
import { SecretStorage } from "./stubs/SecretStorage";
import { VsCodeIdeUtils } from "./util/ideUtils";
import { ContinueSettingKey } from "./util/settingsKeys";
import { getExtensionVersion, isExtensionPrerelease } from "./util/util";
import { getExtensionUri, openEditorAndRevealRange } from "./util/vscode";
import type { VsCodeWebviewProtocol } from "./webviewProtocol";

import type {
  DocumentSymbol,
  FileStatsMap,
  FileType,
  IDE,
  IdeInfo,
  IdeSettings,
  IndexTag,
  Location,
  Problem,
  RangeInFile,
  SignatureHelp,
  TerminalOptions,
  Thread,
} from "core";

function appendLine(content: string, line: string): string {
  if (!content) {
    return line;
  }
  return content.endsWith("\n") ? `${content}${line}` : `${content}\n${line}`;
}

function trimIncompleteLastLine(content: string): string {
  if (!content || content.endsWith("\n")) {
    return content;
  }
  const lastNewline = content.lastIndexOf("\n");
  return lastNewline === -1 ? "" : content.slice(0, lastNewline + 1);
}

class VsCodeIde implements IDE {
  ideUtils: VsCodeIdeUtils;
  secretStorage: SecretStorage;

  constructor(
    private readonly vscodeWebviewProtocolPromise: Promise<VsCodeWebviewProtocol>,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.ideUtils = new VsCodeIdeUtils();
    this.secretStorage = new SecretStorage(context);
  }

  async readSecrets(keys: string[]): Promise<Record<string, string>> {
    const secretValuePromises = keys.map((key) => this.secretStorage.get(key));
    const secretValues = await Promise.all(secretValuePromises);

    return keys.reduce<Record<string, string>>((acc, key, index) => {
      if (secretValues[index] === undefined) {
        return acc;
      }

      acc[key] = secretValues[index];
      return acc;
    }, {});
  }

  async writeSecrets(secrets: { [key: string]: string }): Promise<void> {
    for (const [key, value] of Object.entries(secrets)) {
      await this.secretStorage.store(key, value);
    }
  }

  async fileExists(uri: string): Promise<boolean> {
    try {
      const stat = await this.ideUtils.stat(vscode.Uri.parse(uri));
      return stat !== null;
    } catch (error) {
      if (error instanceof vscode.FileSystemError) {
        return false;
      }
      throw error;
    }
  }

  async gotoDefinition(location: Location): Promise<RangeInFile[]> {
    const result = await executeGotoProvider({
      uri: vscode.Uri.parse(location.filepath),
      line: location.position.line,
      character: location.position.character,
      name: "vscode.executeDefinitionProvider",
    });

    return result;
  }

  async gotoTypeDefinition(location: Location): Promise<RangeInFile[]> {
    const result = await executeGotoProvider({
      uri: vscode.Uri.parse(location.filepath),
      line: location.position.line,
      character: location.position.character,
      name: "vscode.executeTypeDefinitionProvider",
    });

    return result;
  }

  async getSignatureHelp(location: Location): Promise<SignatureHelp | null> {
    const result = await executeSignatureHelpProvider({
      uri: vscode.Uri.parse(location.filepath),
      line: location.position.line,
      character: location.position.character,
      name: "vscode.executeSignatureHelpProvider",
    });

    return result;
  }

  async getReferences(location: Location): Promise<RangeInFile[]> {
    const result = await executeGotoProvider({
      uri: vscode.Uri.parse(location.filepath),
      line: location.position.line,
      character: location.position.character,
      name: "vscode.executeReferenceProvider",
    });

    return result;
  }

  async getDocumentSymbols(
    textDocumentIdentifier: string, // uri
  ): Promise<DocumentSymbol[]> {
    const result = await executeSymbolProvider({
      uri: vscode.Uri.parse(textDocumentIdentifier),
      name: "vscode.executeDocumentSymbolProvider",
    });

    return result;
  }

  onDidChangeActiveTextEditor(callback: (uri: string) => void): void {
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        callback(editor.document.uri.toString());
      }
    });
  }

  showToast: IDE["showToast"] = async (...params) => {
    const [type, message, ...otherParams] = params;
    const { showErrorMessage, showWarningMessage, showInformationMessage } =
      vscode.window;

    switch (type) {
      case "error":
        return showErrorMessage(message, "ログを表示").then((selection) => {
          if (selection === "ログを表示") {
            vscode.commands.executeCommand("workbench.action.toggleDevTools");
          }
        });
      case "info":
        return showInformationMessage(message, ...otherParams);
      case "warning":
        return showWarningMessage(message, ...otherParams);
    }
  };

  async getRepoName(dir: string): Promise<string | undefined> {
    const repo = await this.getRepo(dir);
    const remotes = repo?.state.remotes;
    if (!remotes) {
      return undefined;
    }
    const remote = remotes?.find((r) => r.name === "origin") ?? remotes?.[0];
    if (!remote) {
      return undefined;
    }
    const ownerAndRepo = remote.fetchUrl
      ?.replace(".git", "")
      .split("/")
      .slice(-2);
    return ownerAndRepo?.join("/");
  }

  async getTags(artifactId: string): Promise<IndexTag[]> {
    const workspaceDirs = await this.getWorkspaceDirs();

    const branches = await Promise.all(
      workspaceDirs.map((dir) => this.getBranch(dir)),
    );

    const tags: IndexTag[] = workspaceDirs.map((directory, i) => ({
      directory,
      branch: branches[i],
      artifactId,
    }));

    return tags;
  }

  getIdeInfo(): Promise<IdeInfo> {
    return Promise.resolve({
      ideType: "vscode",
      name: vscode.env.appName,
      version: vscode.version,
      remoteName: vscode.env.remoteName || "local",
      extensionVersion: getExtensionVersion(),
      isPrerelease: isExtensionPrerelease(),
    });
  }

  readRangeInFile(fileUri: string, range: Range): Promise<string> {
    return this.ideUtils.readRangeInFile(
      vscode.Uri.parse(fileUri),
      new vscode.Range(
        new vscode.Position(range.start.line, range.start.character),
        new vscode.Position(range.end.line, range.end.character),
      ),
    );
  }

  async getFileStats(files: string[]): Promise<FileStatsMap> {
    const pathToLastModified: FileStatsMap = {};
    await Promise.all(
      files.map(async (file) => {
        const stat = await this.ideUtils.stat(
          vscode.Uri.parse(file),
          false /* No need to catch ENOPRO exceptions */,
        );
        // ENOENT 等を握りつぶすため stat は undefined になり得る。
        // 存在しないファイルのエントリは作らない。
        if (!stat) {
          return;
        }
        pathToLastModified[file] = {
          lastModified: stat.mtime,
          size: stat.size,
        };
      }),
    );

    return pathToLastModified;
  }

  async getRepo(dir: string): Promise<Repository | undefined> {
    return this.ideUtils.getRepo(vscode.Uri.parse(dir));
  }

  isWorkspaceRemote(): Promise<boolean> {
    return Promise.resolve(vscode.env.remoteName !== undefined);
  }

  getUniqueId(): Promise<string> {
    return Promise.resolve(vscode.env.machineId);
  }

  async getDiff(includeUnstaged: boolean): Promise<string[]> {
    return this.ideUtils.getDiff(includeUnstaged);
  }

  async getClipboardContent() {
    return {
      text: await vscode.env.clipboard.readText(),
      copiedAt: new Date().toISOString(),
    };
  }

  async getTerminalContents(): Promise<string> {
    return this.ideUtils.getTerminalContents(1);
  }

  async getDebugLocals(threadIndex: number): Promise<string> {
    return this.ideUtils.getDebugLocals(threadIndex);
  }

  async getTopLevelCallStackSources(
    threadIndex: number,
    stackDepth: number,
  ): Promise<string[]> {
    return this.ideUtils.getTopLevelCallStackSources(threadIndex, stackDepth);
  }
  async getAvailableThreads(): Promise<Thread[]> {
    return this.ideUtils.getAvailableThreads();
  }

  getWorkspaceDirs(): Promise<string[]> {
    return Promise.resolve(
      this.ideUtils.getWorkspaceDirectories().map((uri) => uri.toString()),
    );
  }

  async writeFile(fileUri: string, contents: string): Promise<void> {
    await vscode.workspace.fs.writeFile(
      vscode.Uri.parse(fileUri),
      Buffer.from(contents),
    );
  }

  async removeFile(fileUri: string): Promise<void> {
    await vscode.workspace.fs.delete(vscode.Uri.parse(fileUri));
  }

  async renameFile(fromUri: string, toUri: string): Promise<void> {
    await vscode.workspace.fs.rename(
      vscode.Uri.parse(fromUri),
      vscode.Uri.parse(toUri),
      { overwrite: false },
    );
  }

  async createDirectory(dirUri: string): Promise<void> {
    await vscode.workspace.fs.createDirectory(vscode.Uri.parse(dirUri));
  }

  showVirtualFile(title: string, contents: string): Promise<void> {
    this.ideUtils.showVirtualFile(title, contents);
    return Promise.resolve();
  }

  async openFile(fileUri: string): Promise<void> {
    await this.ideUtils.openFile(vscode.Uri.parse(fileUri));
  }

  showLines(
    fileUri: string,
    startLine: number,
    endLine: number,
  ): Promise<void> {
    const range = new vscode.Range(
      new vscode.Position(startLine, 0),
      new vscode.Position(endLine, 0),
    );
    void openEditorAndRevealRange(vscode.Uri.parse(fileUri), range)
      .then((editor) => {
        // Select the lines
        editor.selection = new vscode.Selection(
          new vscode.Position(startLine, 0),
          new vscode.Position(endLine, 0),
        );
      })
      .catch((err) => {
        console.error(`showLinesでファイルを開けませんでした: ${fileUri}`, err);
      });
    return Promise.resolve();
  }

  runCommand(
    command: string,
    options: TerminalOptions = { reuseTerminal: true },
  ): Promise<void> {
    let terminal: vscode.Terminal | undefined;
    if (vscode.window.terminals.length && options.reuseTerminal) {
      if (options.terminalName) {
        terminal = vscode.window.terminals.find(
          (t) => t?.name === options.terminalName,
        );
      } else {
        terminal = vscode.window.activeTerminal ?? vscode.window.terminals[0];
      }
    }

    terminal ??= vscode.window.createTerminal(options?.terminalName);
    terminal.show();
    terminal.sendText(command, false);
    return Promise.resolve();
  }

  async saveFile(fileUri: string): Promise<void> {
    await this.ideUtils.saveFile(vscode.Uri.parse(fileUri));
  }

  private static MAX_BYTES = 100000;

  async readFile(fileUri: string): Promise<string> {
    try {
      const uri = vscode.Uri.parse(fileUri);

      // First, check whether it's a notebook document
      // Need to iterate over the cells to get full contents
      const notebook =
        vscode.workspace.notebookDocuments.find((doc) =>
          URI.equal(doc.uri.toString(), uri.toString()),
        ) ??
        (uri.path.endsWith("ipynb")
          ? await vscode.workspace.openNotebookDocument(uri)
          : undefined);
      if (notebook) {
        return notebook
          .getCells()
          .map((cell) => cell.document.getText())
          .join("\n\n");
      }

      // Check whether it's an open document
      const openTextDocument = vscode.workspace.textDocuments.find((doc) =>
        URI.equal(doc.uri.toString(), uri.toString()),
      );
      if (openTextDocument !== undefined) {
        return openTextDocument.getText();
      }

      const fileStats = await this.ideUtils.stat(uri);
      if (fileStats === null || fileStats.size > 10 * VsCodeIde.MAX_BYTES) {
        return "";
      }

      const bytes = await this.ideUtils.readFile(uri);
      if (bytes === null) {
        return "";
      }

      // Truncate the buffer to the first MAX_BYTES
      const truncatedBytes = bytes.slice(0, VsCodeIde.MAX_BYTES);
      const contents = new TextDecoder().decode(truncatedBytes);
      return contents;
    } catch (_e) {
      return "";
    }
  }

  async openUrl(url: string): Promise<void> {
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  async getExternalUri(uri: string): Promise<string> {
    const vsCodeUri = vscode.Uri.parse(uri);
    const externalUri = await vscode.env.asExternalUri(vsCodeUri);
    return externalUri.toString(true);
  }

  getOpenFiles(): Promise<string[]> {
    return Promise.resolve(
      this.ideUtils.getOpenFiles().map((uri) => uri.toString()),
    );
  }

  getCurrentFile() {
    if (!vscode.window.activeTextEditor) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve({
      isUntitled: vscode.window.activeTextEditor.document.isUntitled,
      path: vscode.window.activeTextEditor.document.uri.toString(),
      contents: vscode.window.activeTextEditor.document.getText(),
    });
  }

  getPinnedFiles(): Promise<string[]> {
    const tabArray = vscode.window.tabGroups.all[0].tabs;

    return Promise.resolve(
      tabArray
        .filter((t) => t.isPinned)
        .map((t) => (t.input as vscode.TabInputText).uri.toString()),
    );
  }

  async runRipgrepQuery(
    dirUri: string,
    args: string[],
    options?: {
      killAfterLines?: number;
      timeoutMs?: number;
      timeoutMarker?: string;
    },
  ) {
    const killAfterLines = options?.killAfterLines;
    const timeoutMs = options?.timeoutMs;
    const timeoutMarker = options?.timeoutMarker;
    const relativeDir = vscode.Uri.parse(dirUri).fsPath;
    // ripgrep searches its cwd, so a missing or non-directory cwd surfaces as a
    // misleading "spawn rg.exe ENOENT" from child_process
    if (
      !fs.existsSync(relativeDir) ||
      !fs.statSync(relativeDir).isDirectory()
    ) {
      throw new Error(
        `dirPath は存在するディレクトリである必要があります: ${relativeDir}`,
      );
    }
    const arch = process.env.npm_config_arch || process.arch;
    const binaryName = process.platform === "win32" ? "rg.exe" : "rg";
    const ripGrepUri = vscode.Uri.joinPath(
      getExtensionUri(),
      "out/node_modules",
      `@vscode/ripgrep-${process.platform}-${arch}`,
      "bin",
      binaryName,
    );
    const p = child_process.spawn(ripGrepUri.fsPath, args, {
      cwd: relativeDir,
    });
    let output = "";
    let stderr = "";
    // ripgrep streams one match per line with `-l`, so once enough lines have
    // arrived we can terminate the process early instead of walking the whole
    // tree. ripgrep has no global "stop after N results" flag, hence this kill.
    let killed = false;
    let timedOut = false;
    let lineCount = 0;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    if (timeoutMs !== undefined && timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        killed = true;
        p.kill();
      }, timeoutMs);
    }

    p.stdout.on("data", (data) => {
      const chunk = data.toString();
      output += chunk;
      if (killAfterLines && !killed) {
        lineCount += (chunk.match(/\r?\n/g) ?? []).length;
        if (lineCount >= killAfterLines) {
          killed = true;
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
            timeoutHandle = undefined;
          }
          p.kill();
        }
      }
    });

    p.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    return new Promise<string>((resolve, reject) => {
      p.on("error", (error) => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        reject(error);
      });
      p.on("close", (code) => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        const finalOutput = killed ? trimIncompleteLastLine(output) : output;

        if (killed || code === 0) {
          resolve(
            timedOut && timeoutMarker
              ? appendLine(finalOutput, timeoutMarker)
              : finalOutput,
          );
        } else if (code === 1) {
          // No matches
          resolve(
            "一致が見つかりませんでした。secretsなどの機密ファイル・ディレクトリは検索対象に含まれません。",
          );
        } else {
          // ripgrep writes the actual failure (regex parse error, IO error, ...) to stderr
          reject(
            new Error(
              stderr.trim() || `プロセスが終了コード ${code} で終了しました`,
            ),
          );
        }
      });
    });
  }

  async getFileResults(
    globPattern: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string[]> {
    // 検索経路の除外は Continue のセキュリティ既定だけ。索引専用の ADDITIONAL_INDEXING_IGNORE_* は効かない。

    if (vscode.env.remoteName) {
      if (dirUri) {
        throw new Error(
          "リモートワークスペースでの glob 検索では dirPath はサポートされていません",
        );
      }
      // TODO better tests for this remote search implementation
      // throw new Error("Ripgrep not supported, this workspace is remote");

      // IMPORTANT: findFiles automatically accounts for .gitignore
      // 検索経路は .continueignore を参照しない（ローカル経路の --no-ignore と同じ設計）。
      // findFiles は .gitignore を VS Code 側で処理するため、この経路だけ .gitignore が残る。
      const ignoreGlobs = new Set<string>();
      // Add the security defaults from core
      for (const pattern of defaultSearchIgnorePatterns) {
        ignoreGlobs.add(pattern);
      }

      const ignoreGlobsArray = Array.from(ignoreGlobs);

      const results = await vscode.workspace.findFiles(
        globPattern,
        ignoreGlobs.size ? `{${ignoreGlobsArray.join(",")}}` : null,
        maxResults,
      );
      return results.map((result) => vscode.workspace.asRelativePath(result));
    } else {
      const results: string[] = [];
      const searchDirs = dirUri ? [dirUri] : await this.getWorkspaceDirs();
      for (const dir of searchDirs) {
        const dirResults = await this.runRipgrepQuery(dir, [
          "--files",
          "--iglob",
          globPattern,
          // 検索経路の除外は Continue のセキュリティ既定 glob のみ。
          // .gitignore / .continueignore は --no-ignore で無効化され、否定行（!）にも頼らない。
          // 隠しディレクトリも列挙対象にする（既定 glob 側で .git/ 等は除外済み）。
          "--no-ignore",
          "--hidden",
          ...defaultSearchIgnoreGlobs.flatMap((glob) => ["--glob", glob]),
          ...(maxResults ? ["--max-count", String(maxResults)] : []),
        ]);

        results.push(dirResults);
      }

      const allResults = results.join("\n").split("\n");
      if (maxResults) {
        // In the case of multiple workspaces, maxResults will be applied to each workspace
        // And then the combined results will also be truncated
        return allResults.slice(0, maxResults);
      } else {
        return allResults;
      }
    }
  }

  async getSearchResults(
    query: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string> {
    if (vscode.env.remoteName) {
      throw new Error(
        "このワークスペースはリモートであるため、Ripgrep はサポートされていません",
      );
    }
    const results: string[] = [];

    const searchDirs = dirUri ? [dirUri] : await this.getWorkspaceDirs();

    // A pure-literal query matches identically as regex or fixed-string, so use
    // ripgrep's faster literal matcher (option D).
    const useFixedStrings = isLiteralQuery(query);

    // Run each workspace root concurrently rather than sequentially (option C).
    const dirResultsList = await Promise.all(
      searchDirs.map((dir) =>
        this.runRipgrepQuery(
          dir,
          [
            "-i", // Case-insensitive search
            // 検索経路の除外は Continue のセキュリティ既定 glob のみ（getFileResults と同じ設計）。
            "--no-ignore",
            "--hidden",
            "-l", // Search results are file paths only
            // VCS object stores are never useful for source search yet are
            // often the largest tree in a repo, so exclude them (option A).
            "--glob",
            "!.git/",
            "--glob",
            "!.hg/",
            "--glob",
            "!.svn/",
            ...defaultSearchIgnoreGlobs.flatMap((glob) => ["--glob", glob]),
            ...(useFixedStrings ? ["--fixed-strings"] : []),
            "-e",
            query, // Pattern to search for
            ".", // Directory to search in
          ],
          {
            // With -l each match is one line, so stop ripgrep once we have
            // maxResults matches instead of walking the whole tree (option B).
            killAfterLines: maxResults,
            // Keep ripgrep bounded even when no match is found. The caller must
            // treat marker-present partial output as truncated, not as no match.
            timeoutMs: GREP_SEARCH_TIMEOUT_MS,
            timeoutMarker: GREP_SEARCH_TIMEOUT_MARKER,
          },
        ),
      ),
    );
    results.push(...dirResultsList);

    const searchTimedOut = dirResultsList.some((result) =>
      hasGrepSearchTimeoutMarker(result),
    );
    const allResults: string[] = [];
    const seen = new Set<string>();

    for (const line of results.join("\n").split(/\r?\n/)) {
      if (!line.startsWith("./") && !line.startsWith(".\\")) {
        continue;
      }

      if (seen.has(line)) {
        continue;
      }

      seen.add(line);
      allResults.push(line);

      if (maxResults && allResults.length === maxResults) {
        break;
      }
    }

    if (searchTimedOut) {
      allResults.push(GREP_SEARCH_TIMEOUT_MARKER);
    }

    return allResults.join("\n");
  }

  getProblems(fileUri?: string): Promise<Problem[]> {
    const uri = fileUri
      ? vscode.Uri.parse(fileUri)
      : vscode.window.activeTextEditor?.document.uri;
    if (!uri) {
      return Promise.resolve([]);
    }
    return Promise.resolve(
      vscode.languages.getDiagnostics(uri).map((d) => {
        return {
          filepath: uri.toString(),
          range: {
            start: {
              line: d.range.start.line,
              character: d.range.start.character,
            },
            end: { line: d.range.end.line, character: d.range.end.character },
          },
          message: d.message,
        };
      }),
    );
  }

  async subprocess(command: string, cwd?: string): Promise<[string, string]> {
    return new Promise((resolve, reject) => {
      exec(command, { cwd }, (error, stdout, stderr) => {
        if (error) {
          console.warn(error);
          // reject の理由は Error にする。呼び出し側の toGitError は message を読み取る。
          reject(new Error(stderr));
        }
        resolve([stdout, stderr]);
      });
    });
  }

  async getBranch(dir: string): Promise<string> {
    return this.ideUtils.getBranch(vscode.Uri.parse(dir));
  }

  async getGitRootPath(dir: string): Promise<string | undefined> {
    const root = await this.ideUtils.getGitRoot(vscode.Uri.parse(dir));
    return root?.toString();
  }

  async listDir(dir: string): Promise<[string, FileType][]> {
    const entries = await this.ideUtils.readDirectory(vscode.Uri.parse(dir));
    // vscode.FileType と core の FileType は同じ数値 enum だが nominal 型のため cast する
    return entries === null ? [] : (entries as unknown as [string, FileType][]);
  }

  private getIdeSettingsSync(): IdeSettings {
    const settings = vscode.workspace.getConfiguration(EXTENSION_NAME);
    const remoteConfigServerUrl = settings.get<string | undefined>(
      ContinueSettingKey.REMOTE_CONFIG_SERVER_URL,
      undefined,
    );
    const ideSettings: IdeSettings = {
      remoteConfigServerUrl,
      remoteConfigSyncPeriod: settings.get<number>(
        ContinueSettingKey.REMOTE_CONFIG_SYNC_PERIOD,
        60,
      ),
      userToken: settings.get<string>(ContinueSettingKey.USER_TOKEN, ""),
      continueTestEnvironment: "production",
      pauseCodebaseIndexOnStart: settings.get<boolean>(
        ContinueSettingKey.PAUSE_CODEBASE_INDEX_ON_START,
        false,
      ),
    };
    return ideSettings;
  }

  getIdeSettings(): Promise<IdeSettings> {
    const ideSettings = this.getIdeSettingsSync();
    return Promise.resolve(ideSettings);
  }
}

export { VsCodeIde };
