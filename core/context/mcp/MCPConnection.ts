import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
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
import {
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

export type MCPExtras = {
  ide: IDE;
};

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
  private transport: Transport | null = null;
  private connectionPromise: Promise<unknown> | null = null;
  private stdioOutput: { stdout: string; stderr: string } = {
    stdout: "",
    stderr: "",
  };

  constructor(
    public options: InternalMcpOptions,
    public extras?: MCPExtras,
  ) {
    // Don't construct transport in constructor to avoid blocking
    this.transport = null; // Will be set in connectClient

    this.client = new Client(
      {
        name: "continue-client",
        version: "1.0.0",
      },
      {
        capabilities: {},
      },
    );

    this.abortController = new AbortController();
  }

  private async closeTransportSafely(
    transport: Transport | null | undefined,
  ): Promise<void> {
    if (!transport || typeof transport.close !== "function") {
      return;
    }
    try {
      await transport.close();
    } catch {
      // Best-effort cleanup of in-flight transport
    }
  }

  async disconnect(disable = false) {
    this.abortController.abort();
    const transport = this.transport;
    this.transport = null;
    try {
      await this.client.close();
    } finally {
      try {
        if (transport && typeof transport.close === "function") {
          await transport.close();
        }
      } finally {
        this.status = disable ? "disabled" : "not-connected";
      }
    }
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
      if (this.connectionPromise) {
        await this.connectionPromise;
        return;
      }
    }

    this.status = "connecting";
    this.tools = [];
    this.prompts = [];
    this.resources = [];
    this.resourceTemplates = [];
    this.errors = [];
    this.infos = [];
    this.stdioOutput = { stdout: "", stderr: "" };

    this.abortController.abort();
    this.abortController = new AbortController();
    const internalSignal = this.abortController.signal;

    // currently support oauth for sse transports only
    if (this.options.type === "sse") {
      if (!this.options.requestOptions) {
        this.options.requestOptions = {
          headers: {},
        };
      }
      const accessToken = await getOauthToken(
        this.options.url,
        this.extras?.ide!,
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
        `${this.options.name} MCP Server has unresolved secrets: ${unrendered.join(", ")}.
For personal use you can set the secret in the hub at https://continue.dev/settings/secrets.
Org-level secrets can only be used for MCP by Background Agents (https://docs.continue.dev/hub/agents/overview) when \"Include in Env\" is enabled.`,
      );
    }

    if (externalSignal.aborted || internalSignal.aborted) {
      return;
    }

    const timeoutController = new AbortController();
    let pendingTransport: Transport | null = null;
    let onExternalAbort: (() => void) | undefined;
    let onInternalAbort: (() => void) | undefined;
    let onTimeoutAbort: (() => void) | undefined;
    let connectionTimeout: ReturnType<typeof setTimeout> | undefined;

    const isAborted = () => externalSignal.aborted || internalSignal.aborted;
    const isCancelled = () => isAborted() || timeoutController.signal.aborted;

    const closePendingTransport = () => {
      const transport = pendingTransport;
      pendingTransport = null;
      return this.closeTransportSafely(transport);
    };

    const clearConnectionTimeout = () => {
      if (connectionTimeout !== undefined) {
        clearTimeout(connectionTimeout);
        connectionTimeout = undefined;
      }
    };

    const cleanupListeners = () => {
      if (onExternalAbort) {
        externalSignal.removeEventListener("abort", onExternalAbort);
        onExternalAbort = undefined;
      }
      if (onInternalAbort) {
        internalSignal.removeEventListener("abort", onInternalAbort);
        onInternalAbort = undefined;
      }
      if (onTimeoutAbort) {
        timeoutController.signal.removeEventListener("abort", onTimeoutAbort);
        onTimeoutAbort = undefined;
      }
      clearConnectionTimeout();
    };

    const connectTransport = async (
      transport: Transport,
      retryOnStdioAlreadyStarted = false,
    ): Promise<boolean> => {
      if (isCancelled()) {
        void this.closeTransportSafely(transport);
        return false;
      }

      pendingTransport = transport;
      try {
        await this.client.connect(transport, {});
      } catch (error) {
        if (isCancelled()) {
          void closePendingTransport();
          return false;
        }
        // Allow the case where for whatever reason is already connected
        if (
          retryOnStdioAlreadyStarted &&
          error instanceof Error &&
          error.message.startsWith("StdioClientTransport already started")
        ) {
          await this.client.close();
          if (isCancelled()) {
            void closePendingTransport();
            return false;
          }
          try {
            await this.client.connect(transport);
          } catch (retryError) {
            if (isCancelled()) {
              void closePendingTransport();
              return false;
            }
            await closePendingTransport();
            throw retryError;
          }
        } else {
          await closePendingTransport();
          throw error;
        }
      }

      if (isCancelled()) {
        void closePendingTransport();
        return false;
      }

      this.transport = transport;
      pendingTransport = null;
      return true;
    };

    const connectionPromise = Promise.race([
      // If aborted by a refresh or other, cancel and don't do anything
      new Promise<void>((resolve) => {
        onExternalAbort = () => {
          clearConnectionTimeout();
          void closePendingTransport();
          resolve(undefined);
        };
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }),
      new Promise<void>((resolve) => {
        onInternalAbort = () => {
          clearConnectionTimeout();
          void closePendingTransport();
          resolve(undefined);
        };
        internalSignal.addEventListener("abort", onInternalAbort, {
          once: true,
        });
      }),
      (async () => {
        connectionTimeout = setTimeout(
          () => timeoutController.abort(),
          this.options.timeout ?? DEFAULT_MCP_TIMEOUT,
        );

        try {
          await Promise.race([
            new Promise<never>((_, reject) => {
              onTimeoutAbort = () => {
                void closePendingTransport();
                reject(new Error("Connection timed out"));
              };
              timeoutController.signal.addEventListener(
                "abort",
                onTimeoutAbort,
                { once: true },
              );
            }),
            (async () => {
              const connected = await this.establishTransport(
                connectTransport,
                isCancelled,
              );
              if (!connected || isCancelled()) {
                return;
              }

              await this.loadServerCapabilities(
                timeoutController.signal,
                isCancelled,
              );

              if (isCancelled()) {
                return;
              }

              this.status = "connected";
            })(),
          ]);
        } catch (error) {
          void closePendingTransport();
          if (isAborted()) {
            return;
          }

          // Otherwise it's a connection error
          let errorMessage = `Failed to connect to "${this.options.name}"\n`;
          if (error instanceof Error) {
            const msg = error.message.toLowerCase();
            if (msg.includes("spawn") && msg.includes("enoent")) {
              const command = msg.split(" ")[1];
              errorMessage += `Error: command "${command}" not found. To use this MCP server, install the ${command} CLI.`;
              if (["uv", "uvx"].includes(command)) {
                this.infos.push(
                  'Please install uv by following the installation guide: <a href="https://docs.astral.sh/uv/getting-started/installation/">https://docs.astral.sh/uv/getting-started/installation/</a>',
                );
              }
              if (["node", "npx"].includes(command)) {
                this.infos.push(
                  'Please install npx by following the installation guide: <a href="https://docs.npmjs.com/downloading-and-installing-node-js-and-npm">https://docs.npmjs.com/downloading-and-installing-node-js-and-npm</a>',
                );
              }
            } else {
              errorMessage += "Error: " + error.message;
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
            errorMessage += "\n\nProcess output:";
            if (this.stdioOutput.stdout) {
              errorMessage += `\nSTDOUT:\n${this.stdioOutput.stdout}`;
            }
            if (this.stdioOutput.stderr) {
              errorMessage += `\nSTDERR:\n${this.stdioOutput.stderr}`;
            }
          }

          this.status = "error";
          this.errors.push(errorMessage);
        } finally {
          clearConnectionTimeout();
        }
      })(),
    ]).finally(() => {
      cleanupListeners();
      if (this.connectionPromise === connectionPromise) {
        this.connectionPromise = null;
      }
    });

    this.connectionPromise = connectionPromise;
    await connectionPromise;
  }

  private async establishTransport(
    connectTransport: (
      transport: Transport,
      retryOnStdioAlreadyStarted?: boolean,
    ) => Promise<boolean>,
    isCancelled: () => boolean,
  ): Promise<boolean> {
    if ("command" in this.options) {
      // STDIO: no need to check type, just if command is present
      const transport = await this.constructStdioTransport(this.options);
      return await connectTransport(transport, true);
    }

    if (isCancelled()) {
      return false;
    }

    // SSE/HTTP: if type isn't explicit: try http and fall back to sse
    if (this.options.type === "sse") {
      const transport = this.constructSseTransport(this.options);
      return await connectTransport(transport);
    } else if (this.options.type === "streamable-http") {
      const transport = this.constructHttpTransport(this.options);
      return await connectTransport(transport);
    } else if (this.options.type === "websocket") {
      const transport = this.constructWebsocketTransport(this.options);
      return await connectTransport(transport);
    } else if (this.options.type) {
      throw new Error(`Unsupported transport type: ${this.options.type}`);
    }

    try {
      const transport = this.constructHttpTransport({
        ...this.options,
        type: "streamable-http",
      });
      return await connectTransport(transport);
    } catch {
      if (isCancelled()) {
        return false;
      }
      try {
        const transport = this.constructSseTransport({
          ...this.options,
          type: "sse",
        });
        return await connectTransport(transport);
      } catch (e) {
        if (isCancelled()) {
          return false;
        }
        throw new Error(
          `MCP config with URL and no type specified failed both SSE and HTTP connection: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  private async loadServerCapabilities(
    timeoutSignal: AbortSignal,
    isCancelled: () => boolean,
  ): Promise<void> {
    // TODO register server notification handlers
    // this.client.transport?.onmessage(msg => console.log())
    // this.client.setNotificationHandler(, notification => {
    //   console.log(notification)
    // })
    const capabilities = this.client.getServerCapabilities();

    // Resources <—> Context Provider
    if (capabilities?.resources) {
      if (isCancelled()) {
        return;
      }
      try {
        const { resources } = await this.client.listResources(
          {},
          { signal: timeoutSignal },
        );
        if (isCancelled()) {
          return;
        }
        this.resources = resources;
      } catch (e) {
        if (isCancelled()) {
          return;
        }
        let errorMessage = `Error loading resources for MCP Server ${this.options.name}`;
        if (e instanceof Error) {
          errorMessage += `: ${e.message}`;
        }
        this.errors.push(errorMessage);
      }

      // Resource templates
      if (isCancelled()) {
        return;
      }
      try {
        const { resourceTemplates } = await this.client.listResourceTemplates(
          {},
          { signal: timeoutSignal },
        );
        if (isCancelled()) {
          return;
        }

        this.resourceTemplates = resourceTemplates;
      } catch (e) {
        if (isCancelled()) {
          return;
        }
        let errorMessage = `Error loading resource templates for MCP Server ${this.options.name}`;
        if (e instanceof Error) {
          errorMessage += `: ${e.message}`;
        }
        this.errors.push(errorMessage);
      }
    }

    // Tools <—> Tools
    if (capabilities?.tools) {
      if (isCancelled()) {
        return;
      }
      try {
        const { tools } = await this.client.listTools(
          {},
          { signal: timeoutSignal },
        );
        if (isCancelled()) {
          return;
        }
        this.tools = tools;
      } catch (e) {
        if (isCancelled()) {
          return;
        }
        let errorMessage = `Error loading tools for MCP Server ${this.options.name}`;
        if (e instanceof Error) {
          errorMessage += `: ${e.message}`;
        }
        this.errors.push(errorMessage);
      }
    }

    // Prompts <—> Slash commands
    if (capabilities?.prompts) {
      if (isCancelled()) {
        return;
      }
      try {
        const { prompts } = await this.client.listPrompts(
          {},
          { signal: timeoutSignal },
        );
        if (isCancelled()) {
          return;
        }
        this.prompts = prompts;
      } catch (e) {
        if (isCancelled()) {
          return;
        }
        let errorMessage = `Error loading prompts for MCP Server ${this.options.name}`;
        if (e instanceof Error) {
          errorMessage += `: ${e.message}`;
        }
        this.errors.push(errorMessage);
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
    if (cwd.charAt(0) === "/") {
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
      options.args || [],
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
    return await this.client.readResource(
      { uri },
      {
        timeout: this.options.timeout,
      },
    );
  }
}

export default MCPConnection;
