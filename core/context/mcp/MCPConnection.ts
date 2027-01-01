// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { homedir } from "os";
import { fileURLToPath } from "url";

import {
  decodeSecretLocation,
  getTemplateVariables,
} from "@continuedev/config-yaml";
import {
  SSEClientTransport,
  SseError,
} from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocketClientTransport } from "@modelcontextprotocol/sdk/client/websocket.js";
import { Agent as HttpsAgent } from "https";
import type {
  IDE,
  InternalMcpOptions,
  InternalSseMcpOptions,
  InternalStdioMcpOptions,
  InternalStreamableHttpMcpOptions,
  InternalWebsocketMcpOptions,
  MCPConnectionStatus,
  MCPPrompt,
  MCPResource,
  MCPResourceTemplate,
  MCPServerStatus,
  MCPTool,
} from "../..";
import { resolveRelativePathInDir } from "../../util/ideUtils";
import { getEnvPathFromUserShell } from "../../util/shellPath";
import { getOauthToken } from "./MCPOauth";

const DEFAULT_MCP_TIMEOUT = 20_000; // 20 seconds

// Commands that are batch scripts on Windows and need cmd.exe to execute
const WINDOWS_BATCH_COMMANDS = [
  "npx",
  "uv",
  "uvx",
  "pnpx",
  "dlx",
  "nx",
  "bunx",
];

const COMMONS_ENV_VARS = ["HOME", "USER", "USERPROFILE", "LOGNAME", "USERNAME"];

function is401Error(error: unknown) {
  return (
    (error instanceof SseError && error.code === 401) ||
    (error instanceof Error && error.message.includes("401")) ||
    (error instanceof Error && error.message.includes("Unauthorized"))
  );
}

/**
 * Close a client/transport without letting a cleanup error break the caller.
 * Closing is what actually stops a spawned stdio MCP server process, so it must
 * never be skipped because of an unrelated error.
 */
async function closeQuietly(
  target: { close: () => Promise<void> } | undefined,
  description: string,
): Promise<void> {
  if (!target) {
    return;
  }
  try {
    await target.close();
  } catch (error) {
    console.error(`Error closing ${description}`, error);
  }
}

export interface MCPExtras {
  ide: IDE;
}

class MCPConnection {
  public client: Client;
  public abortController: AbortController;
  public status: MCPConnectionStatus = "not-connected";
  public isProtectedResource = false;
  public errors: string[] = [];
  public infos: string[] = [];
  public prompts: MCPPrompt[] = [];
  public tools: MCPTool[] = [];
  public resources: MCPResource[] = [];
  public resourceTemplates: MCPResourceTemplate[] = [];
  /**
   * The transport owned by the most recent connection attempt.
   * It is assigned as soon as it is constructed (before connecting), so that a
   * failed or timed out handshake cannot leave the server process unreachable.
   */
  private transport: Transport | undefined;
  private connectionPromise: Promise<unknown> | null = null;
  /** True while a connection attempt owns this connection. */
  private connecting = false;
  private stdioOutput: { stdout: string; stderr: string } = {
    stdout: "",
    stderr: "",
  };

  constructor(
    public options: InternalMcpOptions,
    public extras?: MCPExtras,
  ) {
    // Don't construct transport in constructor to avoid blocking
    this.client = MCPConnection.createClient();
    this.abortController = new AbortController();
  }

  private static createClient(): Client {
    return new Client(
      {
        name: "continue-client",
        version: "1.0.0",
      },
      {
        capabilities: {},
      },
    );
  }

  async disconnect(disable = false) {
    this.abortController.abort();
    if (this.connectionPromise) {
      await this.connectionPromise.catch(() => undefined);
    }
    await this.closeCurrentConnection();
    this.status = disable ? "disabled" : "not-connected";
  }

  /**
   * Release the client/transport pair currently held by this connection.
   * The transport is closed explicitly as well, because a transport that was
   * started (process already spawned) but never handshaked successfully is not
   * owned by the Client anymore.
   */
  private async closeCurrentConnection(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.transport = undefined;

    await closeQuietly(client, `MCP client ${this.options.name}`);
    await closeQuietly(transport, `MCP transport ${this.options.name}`);
  }

  getStatus(): MCPServerStatus {
    return {
      ...this.options,
      errors: this.errors,
      infos: this.infos,
      prompts: this.prompts,
      resources: this.resources,
      resourceTemplates: this.resourceTemplates,
      tools: this.tools,
      status: this.status,
      isProtectedResource: this.isProtectedResource,
    };
  }

  async connectClient(forceRefresh: boolean, externalSignal: AbortSignal) {
    if (this.status === "disabled") {
      return;
    }
    if (!forceRefresh) {
      // Already connected
      if (this.status === "connected") {
        return;
      }

      // Connection is already in progress; wait for it to complete
      if (this.connectionPromise || this.connecting) {
        await this.connectionPromise;
        return;
      }
    }

    // Ownership of the connection is taken synchronously: an attempt that is
    // still running is marked as superseded before it can launch another server
    // process, and it stops touching status/tools/errors from here on.
    this.abortController.abort();
    this.abortController = new AbortController();
    const attemptController = this.abortController;
    // True once another refresh or a disconnect has taken this connection over.
    const isSuperseded = () =>
      attemptController.signal.aborted || externalSignal.aborted;
    // A newer attempt replaces the connection's controller and owns the status
    // and the cleanup from then on, so this attempt must not act behind its back.
    const ownsConnection = () => this.abortController === attemptController;
    this.status = "connecting";
    this.connecting = true;

    // Wait until the previous attempt released its transport before connecting
    // again. Otherwise a reconnect stacks a second attempt on top of the running
    // one and the same MCP server ends up launched more than once.
    if (this.connectionPromise) {
      await this.connectionPromise.catch(() => undefined);
    }

    // Release the previous connection (server process/socket included) before
    // connecting again. Skipping this is what made "再接続" keep the old server
    // alive and fail the new handshake with "Already connected to a transport".
    await this.closeCurrentConnection();

    if (!ownsConnection()) {
      // A newer request took over while awaiting; that request owns the rest.
      return;
    }

    this.tools = [];
    this.prompts = [];
    this.resources = [];
    this.resourceTemplates = [];
    this.errors = [];
    this.infos = [];
    this.stdioOutput = { stdout: "", stderr: "" };

    // currently support oauth for sse transports only
    if (this.options.type === "sse" && this.extras?.ide) {
      this.options.requestOptions ??= {
        headers: {},
      };
      const accessToken = await getOauthToken(
        this.options.url,
        this.extras.ide,
      );
      if (accessToken) {
        this.isProtectedResource = true;
        this.options.requestOptions.headers = {
          ...this.options.requestOptions.headers,
          Authorization: `Bearer ${accessToken}`,
        };
      }
    }

    const vars = getTemplateVariables(JSON.stringify(this.options));
    const unrendered = vars.map((v) => {
      const stripped = v.replace("secrets.", "");
      try {
        return decodeSecretLocation(stripped).secretName;
      } catch {
        return stripped;
      }
    });

    if (unrendered.length > 0) {
      this.errors.push(
        `${this.options.name} MCP サーバーに解決されていないシークレットがあります: ${unrendered.join(", ")}.
個人利用の場合は、hub (https://continue.dev/settings/secrets) でシークレットを設定できます。
組織レベルのシークレットは、「Include in Env」が有効な場合にのみ、Background Agents (https://docs.continue.dev/hub/agents/overview) によって MCP で使用できます。`,
      );
    }

    // Every attempt uses its own Client: the MCP SDK allows only one transport
    // per Client instance, and reusing the previous instance is what made a
    // reconnect throw while the previous server kept running.
    if (!ownsConnection()) {
      return;
    }
    const client = MCPConnection.createClient();
    this.client = client;

    const attemptPromise = Promise.race([
      // If aborted by a refresh or other, cancel and don't do anything
      new Promise((resolve) => {
        externalSignal.addEventListener("abort", () => {
          resolve(undefined);
        });
      }),
      new Promise((resolve) => {
        attemptController.signal.addEventListener("abort", () => {
          resolve(undefined);
        });
      }),
      (async () => {
        const timeoutController = new AbortController();
        const connectionTimeout = setTimeout(() => {
          timeoutController.abort();
        }, this.options.timeout ?? DEFAULT_MCP_TIMEOUT);
        // Set once this attempt is over (timed out or failed). A handshake that
        // finishes later must not resurrect an attempt whose transport was
        // already closed, otherwise the status would claim "connected" for a
        // server that is not reachable anymore.
        let attemptAbandoned = false;
        const isAttemptLive = () => !attemptAbandoned && !isSuperseded();

        try {
          await Promise.race([
            new Promise((_, reject) => {
              timeoutController.signal.addEventListener("abort", () => {
                reject(new Error("Connection timed out"));
              });
            }),
            (async () => {
              const opened = await this.connectTransport(client, isAttemptLive);
              if (!opened) {
                // This attempt was superseded: no server was launched for it and
                // the attempt that took over owns the cleanup.
                return;
              }
              if (!isAttemptLive()) {
                // The attempt was given up on while the handshake was still
                // running, so its transport is closed and requests would fail.
                return;
              }

              // TODO register server notification handlers
              // this.client.transport?.onmessage(msg => console.log())
              // this.client.setNotificationHandler(, notification => {
              //   console.log(notification)
              // })
              const capabilities = client.getServerCapabilities();

              // Resources <—> Context Provider
              if (capabilities?.resources) {
                try {
                  const { resources } = await client.listResources(
                    {},
                    { signal: timeoutController.signal },
                  );
                  this.resources = resources;
                } catch (e) {
                  let errorMessage = `MCPサーバー ${this.options.name} のリソースの読み込み中にエラーが発生しました`;
                  if (e instanceof Error) {
                    errorMessage += `: ${e.message}`;
                  }
                  this.errors.push(errorMessage);
                }

                // Resource templates
                try {
                  const { resourceTemplates } =
                    await client.listResourceTemplates(
                      {},
                      { signal: timeoutController.signal },
                    );

                  this.resourceTemplates = resourceTemplates;
                } catch (e) {
                  let errorMessage = `MCPサーバー ${this.options.name} のリソーステンプレートの読み込み中にエラーが発生しました`;
                  if (e instanceof Error) {
                    errorMessage += `: ${e.message}`;
                  }
                  this.errors.push(errorMessage);
                }
              }

              // Tools <—> Tools
              if (capabilities?.tools) {
                try {
                  const { tools } = await client.listTools(
                    {},
                    { signal: timeoutController.signal },
                  );
                  this.tools = tools;
                } catch (e) {
                  let errorMessage = `MCPサーバー ${this.options.name} のツールの読み込み中にエラーが発生しました`;
                  if (e instanceof Error) {
                    errorMessage += `: ${e.message}`;
                  }
                  this.errors.push(errorMessage);
                }
              }

              // Prompts <—> Slash commands
              if (capabilities?.prompts) {
                try {
                  const { prompts } = await client.listPrompts(
                    {},
                    { signal: timeoutController.signal },
                  );
                  this.prompts = prompts;
                } catch (e) {
                  let errorMessage = `MCPサーバー ${this.options.name} のプロンプトの読み込み中にエラーが発生しました`;
                  if (e instanceof Error) {
                    errorMessage += `: ${e.message}`;
                  }
                  this.errors.push(errorMessage);
                }
              }
            })(),
          ]);

          if (!isAttemptLive()) {
            // A newer attempt owns this connection (and its status) by now.
            return;
          }
          this.status = "connected";
        } catch (error) {
          attemptAbandoned = true;
          // Otherwise it's a connection error
          let errorMessage = `"${this.options.name}" への接続に失敗しました\n`;
          if (error instanceof Error) {
            const msg = error.message.toLowerCase();
            if (msg.includes("spawn") && msg.includes("enoent")) {
              const command = msg.split(" ")[1];
              errorMessage += `エラー: コマンド "${command}" が見つかりません。このMCPサーバーを使用するには、${command} CLIをインストールしてください。`;
              if (["uv", "uvx"].includes(command)) {
                this.infos.push(
                  'インストールガイドに従って uv をインストールしてください: <a href="https://docs.astral.sh/uv/getting-started/installation/">https://docs.astral.sh/uv/getting-started/installation/</a>',
                );
              }
              if (["node", "npx"].includes(command)) {
                this.infos.push(
                  'インストールガイドに従って npx をインストールしてください: <a href="https://docs.npmjs.com/downloading-and-installing-node-js-and-npm">https://docs.npmjs.com/downloading-and-installing-node-js-and-npm</a>',
                );
              }
            } else {
              errorMessage += "エラー: " + error.message;
            }
          }

          if (is401Error(error)) {
            this.isProtectedResource = true;
          }

          // Include stdio output if available for stdio transport
          if (
            this.options.type === "stdio" &&
            (this.stdioOutput.stdout || this.stdioOutput.stderr)
          ) {
            errorMessage += "\n\nプロセス出力:";
            if (this.stdioOutput.stdout) {
              errorMessage += `\n標準出力:\n${this.stdioOutput.stdout}`;
            }
            if (this.stdioOutput.stderr) {
              errorMessage += `\n標準エラー出力:\n${this.stdioOutput.stderr}`;
            }
          }

          // An attempt that was taken over must not report a status for a
          // connection it no longer owns.
          if (!isSuperseded()) {
            this.status = "error";
            this.errors.push(errorMessage);
          }

          // Never leave a half-open transport (and the server process it spawned)
          // behind. When a newer attempt already took over, that attempt performs
          // the cleanup instead.
          if (ownsConnection()) {
            await this.closeCurrentConnection();
          }
        } finally {
          if (ownsConnection()) {
            this.connectionPromise = null;
            this.connecting = false;
          }
          clearTimeout(connectionTimeout);
        }
      })(),
    ]);

    this.connectionPromise = attemptPromise;
    await attemptPromise;
  }

  /**
   * Create the transport for the current attempt and connect it with the
   * attempt's own Client.
   * Returns false when the attempt is no longer live (superseded or abandoned)
   * before a transport was opened, so that the caller knows that no server was
   * launched for this attempt.
   */
  private async connectTransport(
    client: Client,
    isAttemptLive: () => boolean,
  ): Promise<boolean> {
    const openTransport = async (transport: Transport): Promise<boolean> => {
      if (!isAttemptLive()) {
        // A dead attempt must not launch a server that nobody keeps a handle
        // on. Nothing is spawned yet, so closing the transport is enough.
        await closeQuietly(transport, `MCP transport ${this.options.name}`);
        return false;
      }
      // Tracked before connecting: connect() is what spawns a stdio server, and
      // even a failed handshake has to stay closable.
      this.transport = transport;
      await client.connect(transport, {});
      return true;
    };

    if ("command" in this.options) {
      // STDIO: no need to check type, just if command is present
      return openTransport(await this.constructStdioTransport(this.options));
    }

    // SSE/HTTP: if type isn't explicit: try http and fall back to sse
    if (this.options.type === "sse") {
      return openTransport(this.constructSseTransport(this.options));
    }
    if (this.options.type === "streamable-http") {
      return openTransport(this.constructHttpTransport(this.options));
    }
    if (this.options.type === "websocket") {
      return openTransport(this.constructWebsocketTransport(this.options));
    }
    if (this.options.type) {
      // 全 transport を処理済みで型上は never。ただし config 由来の未知値は
      // 実行時に届いうるため、文字列化してメッセージへ残す。
      throw new Error(
        `サポートされていないトランスポートタイプです: ${String(this.options.type)}`,
      );
    }

    const httpTransport = this.constructHttpTransport({
      ...this.options,
      type: "streamable-http",
    });
    try {
      return await openTransport(httpTransport);
    } catch {
      if (!isAttemptLive()) {
        return false;
      }

      // The Client still holds the transport that failed, so it has to be
      // released before another transport is handed to the same Client.
      await closeQuietly(client, `MCP client ${this.options.name}`);
      await closeQuietly(httpTransport, `MCP transport ${this.options.name}`);
      this.transport = undefined;

      try {
        return await openTransport(
          this.constructSseTransport({
            ...this.options,
            type: "sse",
          }),
        );
      } catch (sseError) {
        throw new Error(
          `URLは指定されていますがタイプが指定されていないMCP設定は、SSEとHTTPの両方の接続に失敗しました: ${sseError instanceof Error ? sseError.message : String(sseError)}`,
          { cause: sseError },
        );
      }
    }
  }

  /**
   * Resolves the command and arguments for the current platform
   * On Windows, batch script commands need to be executed via cmd.exe
   * UNLESS we're connected to a WSL remote (where Linux commands should run)
   * @param originalCommand The original command
   * @param originalArgs The original command arguments
   * @returns An object with the resolved command and arguments
   */
  private async resolveCommandForPlatform(
    originalCommand: string,
    originalArgs: string[],
  ): Promise<{ command: string; args: string[] }> {
    // Check if we're on Windows host connected to WSL remote
    const ideInfo = await this.extras?.ide?.getIdeInfo();
    const isWindowsHostWithWslRemote =
      process.platform === "win32" && ideInfo?.remoteName === "wsl";

    // If not on Windows, or connected to WSL, or not a batch command, return as-is
    if (
      process.platform !== "win32" ||
      isWindowsHostWithWslRemote ||
      !WINDOWS_BATCH_COMMANDS.includes(originalCommand)
    ) {
      return { command: originalCommand, args: originalArgs };
    }

    // On Windows (local), we need to execute batch commands via cmd.exe
    // Format: cmd.exe /c command [args]
    return {
      command: "cmd.exe",
      args: ["/c", originalCommand, ...originalArgs],
    };
  }

  /**
   * Resolves the current working directory of the current workspace.
   * @param cwd The cwd parameter provided by user.
   * @returns Current working directory (user-provided cwd or workspace root).
   */
  private async resolveCwd(cwd?: string) {
    if (!cwd) {
      return this.resolveWorkspaceCwd(undefined);
    }

    if (cwd.startsWith("file://")) {
      return fileURLToPath(cwd);
    }

    // Return cwd if cwd is an absolute path.
    if (cwd.startsWith("/")) {
      return cwd;
    }

    return this.resolveWorkspaceCwd(cwd);
  }

  private async resolveWorkspaceCwd(cwd: string | undefined) {
    const IDE = this.extras?.ide;
    if (IDE) {
      const target = cwd ?? ".";
      const resolved = await resolveRelativePathInDir(target, IDE);
      if (resolved) {
        if (resolved.startsWith("file://")) {
          return fileURLToPath(resolved);
        }
        // Remote URIs (e.g. vscode-remote://ssh-remote+host/path) cannot be
        // used as a local cwd for child_process.spawn(). When the extension
        // runs in the Local Extension Host on Windows while connected to a
        // remote workspace, fall back to the user's home directory.
        if (resolved.includes("://")) {
          return homedir();
        }
        return resolved;
      }
      return resolved;
    }
    return cwd;
  }

  private constructWebsocketTransport(
    options: InternalWebsocketMcpOptions,
  ): WebSocketClientTransport {
    return new WebSocketClientTransport(new URL(options.url));
  }

  private constructSseTransport(
    options: InternalSseMcpOptions,
  ): SSEClientTransport {
    const sseAgent =
      options.requestOptions?.verifySsl === false
        ? new HttpsAgent({ rejectUnauthorized: false })
        : undefined;

    // Merge apiKey into headers if provided
    const headers = {
      ...options.requestOptions?.headers,
      ...(options.apiKey && { Authorization: `Bearer ${options.apiKey}` }),
    };

    return new SSEClientTransport(new URL(options.url), {
      eventSourceInit: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            headers: {
              ...init?.headers,
              ...headers,
            },
            ...(sseAgent && { agent: sseAgent }),
          }),
      },
      requestInit: {
        headers,
        ...(sseAgent && { agent: sseAgent }),
      },
    });
  }

  private constructHttpTransport(
    options: InternalStreamableHttpMcpOptions,
  ): StreamableHTTPClientTransport {
    const { url, requestOptions } = options;
    const streamableAgent =
      requestOptions?.verifySsl === false
        ? new HttpsAgent({ rejectUnauthorized: false })
        : undefined;

    // Merge apiKey into headers if provided
    const headers = {
      ...requestOptions?.headers,
      ...(options.apiKey && { Authorization: `Bearer ${options.apiKey}` }),
    };

    return new StreamableHTTPClientTransport(new URL(url), {
      requestInit: {
        headers,
        ...(streamableAgent && { agent: streamableAgent }),
      },
    });
  }

  private async constructStdioTransport(
    options: InternalStdioMcpOptions,
  ): Promise<StdioClientTransport> {
    const commonEnvVars: Record<string, string> = Object.fromEntries(
      COMMONS_ENV_VARS.filter((key) => process.env[key] !== undefined).map(
        (key) => [key, process.env[key] as string],
      ),
    );

    const env = {
      ...commonEnvVars,
      ...(options.env ?? {}),
    };

    if (process.env.PATH !== undefined) {
      // Set the initial PATH from process.env
      env.PATH = process.env.PATH;

      // For non-Windows platforms or WSL remotes, try to get the PATH from user shell
      const ideInfo = await this.extras?.ide?.getIdeInfo();
      const isWindowsHostWithWslRemote =
        process.platform === "win32" && ideInfo?.remoteName === "wsl";
      if (process.platform !== "win32" || isWindowsHostWithWslRemote) {
        try {
          const shellEnvPath = await getEnvPathFromUserShell(
            ideInfo?.remoteName,
          );
          if (shellEnvPath && shellEnvPath !== process.env.PATH) {
            env.PATH = shellEnvPath;
          }
        } catch (err) {
          console.error("Error getting PATH:", err);
        }
      }
    }

    const { command, args } = await this.resolveCommandForPlatform(
      options.command,
      options.args ?? [],
    );

    const cwd = await this.resolveCwd(options.cwd);

    const transport = new StdioClientTransport({
      command,
      args,
      env,
      cwd,
      stderr: "pipe",
    });

    // Capture stdio output for better error reporting
    transport.stderr?.on("data", (data: Buffer) => {
      this.stdioOutput.stderr += data.toString();
    });

    return transport;
  }

  async getResource(uri: string) {
    return this.client.readResource(
      { uri },
      {
        timeout: this.options.timeout,
      },
    );
  }
}

export default MCPConnection;
