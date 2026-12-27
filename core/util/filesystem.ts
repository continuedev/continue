// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { exec } from "node:child_process";
import * as fs from "node:fs";

import { fileURLToPath } from "node:url";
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
  ToastType,
} from "../index.js";
import { localPathOrUriToPath } from "./pathToUri";

class FileSystemIde implements IDE {
  constructor(private readonly workspaceDir: string) {}

  readSecrets(_keys: string[]): Promise<Record<string, string>> {
    return Promise.resolve({});
  }

  async writeSecrets(_secrets: { [key: string]: string }): Promise<void> {
    // no-op: ファイルシステム上の IDE にはシークレットの保存先がない
  }

  showToast(
    _type: ToastType,
    _message: string,
    ..._otherParams: unknown[]
  ): Promise<void> {
    return Promise.resolve();
  }

  fileExists(fileUri: string): Promise<boolean> {
    const filepath = fileURLToPath(fileUri);
    return Promise.resolve(fs.existsSync(filepath));
  }

  gotoDefinition(_location: Location): Promise<RangeInFile[]> {
    return Promise.resolve([]);
  }

  gotoTypeDefinition(_location: Location): Promise<RangeInFile[]> {
    return Promise.resolve([]);
  }

  getSignatureHelp(_location: Location): Promise<SignatureHelp | null> {
    return Promise.resolve(null);
  }

  getReferences(_location: Location): Promise<RangeInFile[]> {
    return Promise.resolve([]);
  }

  getDocumentSymbols(_fileUri: string): Promise<DocumentSymbol[]> {
    return Promise.resolve([]);
  }

  onDidChangeActiveTextEditor(_callback: (fileUri: string) => void): void {
    return;
  }

  isWorkspaceRemote(): Promise<boolean> {
    return Promise.resolve(false);
  }

  getIdeSettings(): Promise<IdeSettings> {
    return Promise.resolve({
      remoteConfigServerUrl: undefined,
      remoteConfigSyncPeriod: 60,
      userToken: "",
      continueTestEnvironment: "none",
      pauseCodebaseIndexOnStart: false,
    });
  }

  getFileStats(fileUris: string[]): Promise<FileStatsMap> {
    const result: FileStatsMap = {};
    for (const uri of fileUris) {
      try {
        const filepath = fileURLToPath(uri);
        const stats = fs.statSync(filepath);
        result[uri] = {
          lastModified: stats.mtimeMs,
          size: stats.size,
        };
      } catch (error) {
        console.error(`Error getting last modified time for ${uri}:`, error);
      }
    }
    return Promise.resolve(result);
  }

  getGitRootPath(dir: string): Promise<string | undefined> {
    return Promise.resolve(dir);
  }

  async listDir(dir: string): Promise<[string, FileType][]> {
    const filepath = fileURLToPath(dir);
    const all: [string, FileType][] = fs
      .readdirSync(filepath, { withFileTypes: true })
      .map((dirent) => [
        dirent.name,
        dirent.isDirectory() ? 2 : dirent.isSymbolicLink() ? 64 : 1,
      ]);
    return Promise.resolve(all);
  }

  getRepoName(_dir: string): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }

  async getTags(artifactId: string): Promise<IndexTag[]> {
    const directory = (await this.getWorkspaceDirs())[0];
    return [
      {
        artifactId,
        branch: await this.getBranch(directory),
        directory,
      },
    ];
  }

  getIdeInfo(): Promise<IdeInfo> {
    return Promise.resolve({
      ideType: "vscode",
      name: "na",
      version: "0.1",
      remoteName: "na",
      extensionVersion: "na",
      isPrerelease: false,
    });
  }

  readRangeInFile(_fileUri: string, _range: Range): Promise<string> {
    return Promise.resolve("");
  }

  getUniqueId(): Promise<string> {
    return Promise.resolve("NOT_UNIQUE");
  }

  getDiff(_includeUnstaged: boolean): Promise<string[]> {
    return Promise.resolve([]);
  }

  getClipboardContent(): Promise<{ text: string; copiedAt: string }> {
    return Promise.resolve({ text: "", copiedAt: new Date().toISOString() });
  }

  getTerminalContents(): Promise<string> {
    return Promise.resolve("");
  }

  async getDebugLocals(_threadIndex: number): Promise<string> {
    return Promise.resolve("");
  }

  async getTopLevelCallStackSources(
    _threadIndex: number,
    _stackDepth: number,
  ): Promise<string[]> {
    return Promise.resolve([]);
  }

  async getAvailableThreads(): Promise<Thread[]> {
    return Promise.resolve([]);
  }

  showLines(
    _fileUri: string,
    _startLine: number,
    _endLine: number,
  ): Promise<void> {
    return Promise.resolve();
  }

  getWorkspaceDirs(): Promise<string[]> {
    return Promise.resolve([this.workspaceDir]);
  }

  writeFile(fileUri: string, contents: string): Promise<void> {
    const filepath = fileURLToPath(fileUri);
    return new Promise((resolve, reject) => {
      fs.writeFile(filepath, contents, (err) => {
        if (err) {
          reject(err);
        }
        resolve();
      });
    });
  }

  removeFile(fileUri: string): Promise<void> {
    const filepath = fileURLToPath(fileUri);
    return new Promise((resolve, reject) => {
      fs.unlink(filepath, (err) => {
        if (err) {
          reject(err);
        }
        resolve();
      });
    });
  }

  renameFile(fromUri: string, toUri: string): Promise<void> {
    return new Promise((resolve, reject) => {
      fs.rename(fileURLToPath(fromUri), fileURLToPath(toUri), (err) => {
        if (err) {
          reject(err);
        }
        resolve();
      });
    });
  }

  createDirectory(dirUri: string): Promise<void> {
    return new Promise((resolve, reject) => {
      fs.mkdir(fileURLToPath(dirUri), (err) => {
        if (err) {
          reject(err);
        }
        resolve();
      });
    });
  }

  showVirtualFile(_title: string, _contents: string): Promise<void> {
    return Promise.resolve();
  }

  openFile(_path: string): Promise<void> {
    return Promise.resolve();
  }

  openUrl(_url: string): Promise<void> {
    return Promise.resolve();
  }

  runCommand(_command: string, _options?: TerminalOptions): Promise<void> {
    return Promise.resolve();
  }

  saveFile(_fileUri: string): Promise<void> {
    return Promise.resolve();
  }

  readFile(fileUri: string): Promise<string> {
    const filepath = fileURLToPath(fileUri);
    return new Promise((resolve, reject) => {
      fs.readFile(filepath, "utf8", (err, contents) => {
        if (err) {
          reject(err);
        }
        resolve(contents);
      });
    });
  }

  getCurrentFile(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  getBranch(_dir: string): Promise<string> {
    return Promise.resolve("");
  }

  getOpenFiles(): Promise<string[]> {
    return Promise.resolve([]);
  }

  getPinnedFiles(): Promise<string[]> {
    return Promise.resolve([]);
  }

  getSearchResults(
    _query: string,
    _maxResults?: number,
    _dirUri?: string,
  ): Promise<string> {
    return Promise.resolve("");
  }

  getFileResults(
    _pattern: string,
    _maxResults?: number,
    _dirUri?: string,
  ): Promise<string[]> {
    return Promise.resolve([]);
  }

  async getProblems(_fileUri?: string): Promise<Problem[]> {
    return Promise.resolve([]);
  }

  async subprocess(command: string, cwd?: string): Promise<[string, string]> {
    const cwdPath = localPathOrUriToPath(cwd ?? this.workspaceDir);
    return new Promise((resolve, reject) => {
      exec(
        command,
        {
          cwd: cwdPath,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          // 実IDE(VsCodeIde)と同様、コマンド失敗時はstderrでrejectする
          if (error) {
            reject(new Error(stderr?.trim() || error.message));
            return;
          }
          resolve([stdout, stderr]);
        },
      );
    });
  }
}

export default FileSystemIde;
