// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: MessageIde.ts
// © 2026 Schwarzemona All rights reserved.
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
  Range,
  RangeInFile,
  SignatureHelp,
  TerminalOptions,
  Thread,
} from "core";
import type { FromIdeProtocol } from "core/protocol";
import type { ToIdeFromWebviewOrCoreProtocol } from "core/protocol/ide";

export class MessageIde implements IDE {
  constructor(
    private readonly request: <T extends keyof ToIdeFromWebviewOrCoreProtocol>(
      messageType: T,
      data: ToIdeFromWebviewOrCoreProtocol[T][0],
    ) => Promise<ToIdeFromWebviewOrCoreProtocol[T][1]>,
    private readonly on: <T extends keyof FromIdeProtocol>(
      messageType: T,
      callback: (data: FromIdeProtocol[T][0]) => FromIdeProtocol[T][1],
    ) => void,
  ) {}

  async readSecrets(keys: string[]): Promise<Record<string, string>> {
    return this.request("readSecrets", { keys });
  }

  async writeSecrets(secrets: { [key: string]: string }): Promise<void> {
    return this.request("writeSecrets", { secrets });
  }

  fileExists(fileUri: string): Promise<boolean> {
    return this.request("fileExists", { filepath: fileUri });
  }

  async gotoDefinition(location: Location): Promise<RangeInFile[]> {
    return this.request("gotoDefinition", { location });
  }

  async gotoTypeDefinition(location: Location): Promise<RangeInFile[]> {
    return this.request("gotoTypeDefinition", { location });
  }

  async getSignatureHelp(location: Location): Promise<SignatureHelp | null> {
    return this.request("getSignatureHelp", { location });
  }

  async getReferences(location: Location): Promise<RangeInFile[]> {
    return this.request("getReferences", { location });
  }

  async getDocumentSymbols(
    textDocumentIdentifier: string,
  ): Promise<DocumentSymbol[]> {
    return this.request("getDocumentSymbols", { textDocumentIdentifier });
  }

  onDidChangeActiveTextEditor(callback: (fileUri: string) => void): void {
    this.on("didChangeActiveTextEditor", (data) => {
      callback(data.filepath);
    });
  }

  getIdeSettings(): Promise<IdeSettings> {
    return this.request("getIdeSettings", undefined);
  }

  getFileStats(files: string[]): Promise<FileStatsMap> {
    return this.request("getFileStats", { files });
  }
  getGitRootPath(dir: string): Promise<string | undefined> {
    return this.request("getGitRootPath", { dir });
  }

  listDir(dir: string): Promise<[string, FileType][]> {
    return this.request("listDir", { dir });
  }

  showToast: IDE["showToast"] = (...params) => {
    return this.request("showToast", params);
  };

  getRepoName(dir: string): Promise<string | undefined> {
    return this.request("getRepoName", { dir });
  }

  getDebugLocals(threadIndex: number): Promise<string> {
    return this.request("getDebugLocals", { threadIndex });
  }

  getTopLevelCallStackSources(
    threadIndex: number,
    stackDepth: number,
  ): Promise<string[]> {
    return this.request("getTopLevelCallStackSources", {
      threadIndex,
      stackDepth,
    });
  }

  getAvailableThreads(): Promise<Thread[]> {
    return this.request("getAvailableThreads", undefined);
  }

  getTags(artifactId: string): Promise<IndexTag[]> {
    return this.request("getTags", artifactId);
  }

  getIdeInfo(): Promise<IdeInfo> {
    return this.request("getIdeInfo", undefined);
  }

  readRangeInFile(filepath: string, range: Range): Promise<string> {
    return this.request("readRangeInFile", { filepath, range });
  }

  isWorkspaceRemote(): Promise<boolean> {
    return this.request("isWorkspaceRemote", undefined);
  }

  getUniqueId(): Promise<string> {
    return this.request("getUniqueId", undefined);
  }

  async getDiff(includeUnstaged: boolean) {
    return this.request("getDiff", { includeUnstaged });
  }

  getClipboardContent(): Promise<{ text: string; copiedAt: string }> {
    return Promise.resolve({
      text: "",
      copiedAt: new Date().toISOString(),
    });
  }

  async getTerminalContents() {
    return this.request("getTerminalContents", undefined);
  }

  async getWorkspaceDirs(): Promise<string[]> {
    return this.request("getWorkspaceDirs", undefined);
  }

  async showLines(
    fileUri: string,
    startLine: number,
    endLine: number,
  ): Promise<void> {
    return this.request("showLines", {
      filepath: fileUri,
      startLine,
      endLine,
    });
  }

  async writeFile(fileUri: string, contents: string): Promise<void> {
    await this.request("writeFile", { path: fileUri, contents });
  }

  async removeFile(fileUri: string): Promise<void> {
    await this.request("removeFile", { path: fileUri });
  }

  async renameFile(fromUri: string, toUri: string): Promise<void> {
    await this.request("renameFile", { fromUri, toUri });
  }

  async createDirectory(dirUri: string): Promise<void> {
    await this.request("createDirectory", { dirUri });
  }

  async showVirtualFile(title: string, contents: string): Promise<void> {
    await this.request("showVirtualFile", { name: title, content: contents });
  }

  async openFile(fileUri: string): Promise<void> {
    return this.request("openFile", { path: fileUri });
  }

  async openUrl(url: string): Promise<void> {
    return this.request("openUrl", url);
  }

  async runCommand(command: string, options?: TerminalOptions): Promise<void> {
    return this.request("runCommand", { command, options });
  }

  async saveFile(fileUri: string): Promise<void> {
    return this.request("saveFile", { filepath: fileUri });
  }

  async readFile(fileUri: string): Promise<string> {
    return this.request("readFile", { filepath: fileUri });
  }

  getOpenFiles(): Promise<string[]> {
    return this.request("getOpenFiles", undefined);
  }

  getCurrentFile() {
    return this.request("getCurrentFile", undefined);
  }

  getPinnedFiles(): Promise<string[]> {
    return this.request("getPinnedFiles", undefined);
  }

  getSearchResults(
    query: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string> {
    return this.request("getSearchResults", { query, maxResults, dirUri });
  }

  getFileResults(
    pattern: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string[]> {
    return this.request("getFileResults", { pattern, maxResults, dirUri });
  }

  getProblems(fileUri: string): Promise<Problem[]> {
    return this.request("getProblems", { filepath: fileUri });
  }

  subprocess(command: string, cwd?: string): Promise<[string, string]> {
    return this.request("subprocess", { command, cwd });
  }

  async getBranch(dir: string): Promise<string> {
    return this.request("getBranch", { dir });
  }
}
