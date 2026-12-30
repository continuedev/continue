// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import chalk from "chalk";
import type { ChatHistoryItem } from "core/index.js";
import express, { Request, Response } from "express";
import http from "http";
import https from "https";
import { ToolPermissionServiceState } from "src/services/ToolPermissionService.js";
import { prependPrompt } from "src/util/promptProcessor.js";
import type { SecureContextOptions } from "tls";

import { runEnvironmentInstallSafe } from "../environment/environmentHandler.js";
import { processCommandFlags } from "../flags/flagProcessor.js";
import { t } from "../i18n.js";
import { setAgentId } from "../index.js";
import { toolPermissionManager } from "../permissions/permissionManager.js";
import {
  getService,
  initializeServices,
  SERVICE_NAMES,
  services,
} from "../services/index.js";
import {
  AgentFileServiceState,
  ConfigServiceState,
  ModelServiceState,
} from "../services/types.js";
import {
  createSession,
  getCompleteStateSnapshot,
  getCurrentSession,
  loadOrCreateSessionById,
} from "../session.js";
import { messageQueue } from "../stream/messageQueue.js";
import { constructSystemMessage } from "../systemMessage.js";
import { reportFailureTool } from "../tools/reportFailure.js";
import { gracefulExit, updateAgentMetadata } from "../util/exit.js";
import { formatError } from "../util/formatError.js";
import { getGitDiffSnapshot } from "../util/git.js";
import { logger } from "../util/logger.js";
import { readStdinSync } from "../util/stdin.js";

import { ExtendedCommandOptions } from "./BaseCommandOptions.js";
import {
  API_KEY_ENV_VAR,
  applyServeHttpGuard,
  createJsonBodyErrorHandler,
  formatListenUrl,
  PAIR_PATH,
  resolveServeNetwork,
  ServeConfigurationError,
  ServeTransport,
  UNPAIR_PATH,
  type ResolvedServeNetwork,
} from "./serve.auth.js";
import {
  checkAgentComplete,
  removePartialAssistantMessage,
  streamChatResponseWithInterruption,
  type ServerState,
} from "./serve.helpers.js";
import {
  createClientErrorHandler,
  type ClientErrorInfo,
} from "./serve.httpErrors.js";
import {
  formatServeMonitorSystem,
  formatServeMonitorUser,
} from "./serve.monitor.js";
import {
  createPairHandler,
  createPairingDisabledHandler,
  createPairingRegistry,
  createTlsChannelGuard,
  createUnpairHandler,
  DEFAULT_SESSION_MAX_LIFETIME_MS,
  MAX_CODE_ATTEMPTS,
  MAX_PAIRING_TTL_MS,
  pairAttemptLogLine,
  PAIRING_TTL_ENV_VAR,
  readPairingFlag,
  resolvePairingTtlMs,
  type PairingRegistry,
} from "./serve.pairing.js";
import {
  attachStartTlsUpgrade,
  createStartTlsGateHandler,
  createStartTlsListenerOptions,
  createTlsSideServerOptions,
  readStartTlsFlag,
  requireStartTlsPaths,
  STARTTLS_UPGRADE_TOKEN,
  type StartTlsHandle,
} from "./serve.starttls.js";
import {
  loadServeTlsMaterial,
  MIN_TLS_VERSION,
  resolveServeTlsPaths,
  startCertificateReloadWatcher,
  type CertificateReloadHandle,
  type ServeTlsMaterial,
} from "./serve.tls.js";
import { startServeTui } from "./serve.tui.js";

interface ServeOptions extends ExtendedCommandOptions {
  timeout?: string;
  port?: string;
  /** Host/interface to bind the HTTP server to (default: loopback) */
  host?: string;
  /** TLS certificate chain PEM file (enables HTTPS) */
  tlsCert?: string;
  /** TLS private key PEM file (required together with --tls-cert) */
  tlsKey?: string;
  /** Explicit opt-in to serve plain HTTP on a non-loopback bind */
  allowInsecureHttp?: boolean;
  /** Upgrade this port from plain HTTP to TLS on request (STARTTLS) */
  starttls?: boolean;
  /** Enable one-time pairing codes as a second credential */
  pairing?: boolean;
  /** Storage identifier for remote sync */
  id?: string;
  /** Print user, assistant, tool, and system progress to this server's console */
  monitor?: boolean;
}

/**
 * Decide whether to enqueue the initial prompt on server startup.
 * We only want to send it when starting a brand-new session; if any non-system
 * messages already exist (e.g., after resume), skip to avoid replaying.
 */
export function shouldQueueInitialPrompt(
  history: ChatHistoryItem[],
  prompt?: string | null,
): boolean {
  if (!prompt) {
    return false;
  }

  // If there are any non-system messages, we already have conversation context
  const hasConversation = history.some(
    (item) => item.message.role !== "system",
  );
  return !hasConversation;
}

export async function serve(prompt?: string, options: ServeOptions = {}) {
  // Set agent ID for error reporting if provided
  setAgentId(options.id);

  // Check if prompt should come from stdin instead of parameter
  let actualPrompt = prompt;
  if (!prompt) {
    // Try to read from stdin (for piped input like: cat file | cn serve)
    const stdinInput = readStdinSync();
    if (stdinInput) {
      actualPrompt = stdinInput;
    }
  }

  const timeoutSeconds = parseInt(options.timeout || "300", 10);
  const timeoutMs = timeoutSeconds * 1000;

  // Resolve the listen configuration before any heavy initialization, so that an
  // unsafe combination (non-loopback bind without an API key, or a broken TLS
  // pair) fails fast and never falls back to plain HTTP.
  let network: ResolvedServeNetwork;
  let resolvedTls: ServeTlsMaterial | null;
  try {
    const startTlsRequested = readStartTlsFlag({ starttls: options.starttls });
    const configuredPaths = resolveServeTlsPaths({
      tlsCert: options.tlsCert,
      tlsKey: options.tlsKey,
    });
    // STARTTLS terminates TLS itself, so it needs the same certificate pair.
    const tlsPaths = startTlsRequested
      ? requireStartTlsPaths(configuredPaths)
      : configuredPaths;
    resolvedTls = tlsPaths ? loadServeTlsMaterial(tlsPaths) : null;
    network = resolveServeNetwork({
      host: options.host,
      port: options.port,
      // Under STARTTLS the listener starts plain, so this stays false; the TLS
      // requirement is met by the upgrade instead of by the socket itself.
      tlsConfigured: tlsPaths !== null && !startTlsRequested,
      startTls: startTlsRequested,
      pairingEnabled: readPairingFlag({ pairing: options.pairing }),
      allowInsecureHttp: Boolean(options.allowInsecureHttp),
    });
  } catch (error) {
    const message =
      error instanceof ServeConfigurationError
        ? error.message
        : formatError(error);
    console.error(chalk.red(message));
    logger.error("Refusing to start the server", message);
    await gracefulExit(1);
    return;
  }

  // The const alias is what closures see, so TLS stays narrowed to non-null where
  // it is used later.
  const tlsMaterial = resolvedTls;

  // Transport mode is decided once here: direct TLS, STARTTLS upgrade, or plain.
  const startTlsEnabled = network.transport === ServeTransport.StartTls;

  // TLS options live in a mutable binding so a certificate reload also reaches the
  // STARTTLS handshake path; a direct TLS server gets the same update through
  // `setSecureContext`.
  let currentTlsOptions: SecureContextOptions | null = tlsMaterial
    ? tlsMaterial.serverOptions
    : null;

  // Pairing state lives only in this process: one code issued at startup, and at
  // most one session token derived from it.
  const pairingTtl = resolvePairingTtlMs();
  const pairingRegistry: PairingRegistry | null = network.pairingEnabled
    ? createPairingRegistry({ ttlMs: pairingTtl.ttlMs })
    : null;

  // Environment install script will be deferred until after server startup to avoid blocking

  // Initialize services with tool permission overrides
  const { permissionOverrides } = processCommandFlags(options);

  await initializeServices({
    options,
    toolPermissionOverrides: permissionOverrides,
    // serve provides an interactive TUI, so its services must not be headless.
    // Onboarding stays skipped because services are initialized before the TUI.
    headless: false,
    skipOnboarding: true,
  });

  // Get initialized services from the service container
  const [configState, modelState, permissionsState, agentFileState] =
    await Promise.all([
      getService<ConfigServiceState>(SERVICE_NAMES.CONFIG),
      getService<ModelServiceState>(SERVICE_NAMES.MODEL),
      getService<ToolPermissionServiceState>(SERVICE_NAMES.TOOL_PERMISSIONS),
      getService<AgentFileServiceState>(SERVICE_NAMES.AGENT_FILE),
    ]);

  if (!configState.config || !modelState.llmApi || !modelState.model) {
    throw new Error("Failed to initialize required services");
  }

  const { config, llmApi, model } = {
    config: configState.config,
    llmApi: modelState.llmApi,
    model: modelState.model,
  };

  // Log configuration information
  const assistantName = config.name;
  const modelProvider = model.provider;
  const modelName = model.model;

  console.log(chalk.blue(`\n${t("Configuration:", "設定:")}`));
  console.log(
    chalk.dim(`  ${t("Assistant", "アシスタント")}: ${assistantName}`),
  );
  console.log(
    chalk.dim(`  ${t("Model", "モデル")}: ${modelProvider}/${modelName}`),
  );
  if (options.config) {
    console.log(
      chalk.dim(`  ${t("Config file", "設定ファイル")}: ${options.config}`),
    );
  }

  // Initialize session with system message
  const systemMessage = await constructSystemMessage(
    permissionsState.currentMode,
    options.rule,
    undefined,
    true,
  );

  const initialHistory: ChatHistoryItem[] = [];
  if (systemMessage) {
    initialHistory.push({
      message: { role: "system" as const, content: systemMessage },
      contextItems: [],
    });
  }

  const trimmedId = options.id?.trim();
  const session =
    trimmedId && trimmedId.length > 0
      ? loadOrCreateSessionById(trimmedId, initialHistory)
      : createSession(initialHistory);

  // Align ChatHistoryService with server session and enable remote mode
  try {
    await services.chatHistory.initialize(session, false);
  } catch {
    // Fallback: continue even if service init fails; stream will still work with arrays
  }

  // Initialize server state
  const state: ServerState = {
    session,
    config,
    model,
    isProcessing: false,
    lastActivity: Date.now(),
    currentAbortController: null,
    serverRunning: true,
    pendingPermission: null,
  };

  let serveTuiUnmount: (() => void) | null = null;
  const stopServeTui = (): void => {
    serveTuiUnmount?.();
    serveTuiUnmount = null;
  };

  const syncSessionHistory = () => {
    try {
      state.session.history = services.chatHistory.getHistory();
    } catch (e) {
      logger.debug(
        `Failed to sync session history from ChatHistoryService: ${formatError(e)}`,
      );
    }
  };

  const storageSyncService = services.storageSync;
  let storageSyncActive = await storageSyncService.startFromOptions({
    storageOption: options.id,
    accessToken: null,
    syncSessionHistory,
    getCompleteStateSnapshot: () =>
      getCompleteStateSnapshot(
        state.session,
        state.isProcessing,
        messageQueue.getQueueLength(),
        state.pendingPermission,
      ),
    isActive: () => state.serverRunning,
  });

  const stopStorageSync = () => {
    if (storageSyncActive) {
      storageSyncService.stop();
      storageSyncActive = false;
    }
  };

  // Certificate renewal must not require a restart, so the files are watched and
  // the secure context is swapped in place. Started after the server is created.
  let certificateWatcher: CertificateReloadHandle | null = null;
  const stopCertificateWatcher = () => {
    if (certificateWatcher) {
      certificateWatcher.close();
      certificateWatcher = null;
    }
  };

  const app = express();

  // Unauthenticated GET /health, the bearer-token gate for every route registered
  // below, and the JSON body size limit. When pairing is enabled a session token
  // is accepted in place of the API key.
  applyServeHttpGuard(app, {
    apiKey: network.apiKey,
    sessionVerifier: pairingRegistry
      ? (token) => pairingRegistry.verifySessionToken(token)
      : undefined,
    onAuthFailure: ({ method, path, failures }) =>
      logger.debug(
        `Rejected unauthenticated request: ${method} ${path} (authFailures=${failures})`,
      ),
  });

  // POST /pair trades a one-time pairing code for a session token. It sits
  // outside the bearer gate (the code is the credential) but behind the TLS
  // guard, so a code is never accepted over a plaintext connection.
  app.post(
    PAIR_PATH,
    createTlsChannelGuard(({ method, path }) =>
      logger.debug(`Refused ${method} ${path}: pairing needs a TLS connection`),
    ),
    pairingRegistry
      ? createPairHandler({
          registry: pairingRegistry,
          // Timestamp and address only: never the code, never the token.
          onPairAttempt: (info) => logger.debug(pairAttemptLogLine(info)),
        })
      : createPairingDisabledHandler(),
  );

  // POST /unpair revokes the session owned by the presented bearer token.
  app.post(
    UNPAIR_PATH,
    createTlsChannelGuard(),
    pairingRegistry
      ? createUnpairHandler(pairingRegistry)
      : createPairingDisabledHandler(),
  );

  // GET /state - Return the current state
  app.get("/state", (_req: Request, res: Response) => {
    state.lastActivity = Date.now();
    syncSessionHistory();
    const stateSnapshot = getCompleteStateSnapshot(
      state.session,
      state.isProcessing,
      messageQueue.getQueueLength(),
      state.pendingPermission,
    );
    res.json(stateSnapshot);
  });

  // POST /message - Queue a message and potentially interrupt
  app.post("/message", async (req: Request, res: Response) => {
    state.lastActivity = Date.now();

    const { message } = req.body;
    if (!message) {
      return res.status(400).json({ error: "Message field is required" });
    }

    // Queue the message
    if (options.monitor) {
      console.log(formatServeMonitorUser(String(message)));
    }
    await messageQueue.enqueueMessage(message);

    res.json({
      queued: true,
      position: messageQueue.getQueueLength(),
    });

    // Process messages if not already processing
    if (!state.isProcessing) {
      void processMessages(state, llmApi);
    }
  });

  // POST /permission - Approve or reject pending tool permission
  app.post("/permission", async (req: Request, res: Response) => {
    state.lastActivity = Date.now();

    const { requestId, approved } = req.body;

    if (!state.pendingPermission) {
      return res.status(400).json({ error: "No pending permission request" });
    }

    if (state.pendingPermission.requestId !== requestId) {
      return res.status(400).json({ error: "Invalid request ID" });
    }

    // Remove the permission request message if it exists
    // Permission requests are handled separately in unified format

    // Send the permission response to the toolPermissionManager
    if (approved) {
      toolPermissionManager.approveRequest(requestId);
    } else {
      toolPermissionManager.rejectRequest(requestId);
    }

    // Clear pending permission state
    state.pendingPermission = null;

    res.json({
      success: true,
      approved,
    });
  });

  // POST /pause - Pause the current agent run (like pressing escape in TUI)
  app.post("/pause", async (_req: Request, res: Response) => {
    state.lastActivity = Date.now();

    // Check if there's anything to pause
    if (!state.isProcessing) {
      return res.json({
        success: false,
        message: "No active processing to pause",
      });
    }

    // Abort the current processing
    if (state.currentAbortController) {
      state.currentAbortController.abort();
    }

    // Set isProcessing to false
    state.isProcessing = false;

    res.json({
      success: true,
      message: "Agent run paused",
    });
  });

  // GET /diff - Return git diff against main branch
  app.get("/diff", async (_req: Request, res: Response) => {
    state.lastActivity = Date.now();

    try {
      const diffResult = await getGitDiffSnapshot();

      if (!diffResult.repoFound) {
        res.status(404).json({
          error: "Not in a git repository or main branch doesn't exist",
          diff: "",
        });
        return;
      }

      res.json({
        diff: diffResult.diff,
      });
    } catch (error) {
      logger.error(`Git diff error: ${formatError(error)}`);
      res.status(500).json({
        error: `Failed to get git diff: ${formatError(error)}`,
        diff: "",
      });
    }
  });

  // Track intervals for cleanup
  let inactivityChecker: NodeJS.Timeout | null = null;

  // POST /exit - Gracefully shut down the server
  app.post("/exit", async (_req: Request, res: Response) => {
    console.log(
      chalk.yellow(
        t(
          "\nReceived exit request, shutting down server...",
          "\n終了要求を受け付けました。サーバーを停止します...",
        ),
      ),
    );

    // Respond immediately before shutting down
    res.json({
      message: "Server shutting down",
      success: true,
    });

    // Set server running flag to false to stop processing
    state.serverRunning = false;
    stopServeTui();
    stopStorageSync();
    stopCertificateWatcher();

    // Stop accepting new TLS upgrades and drop every pairing credential. The
    // upgraded connections are released further down, once the response is out.
    startTlsHandle?.close();
    pairingRegistry?.revokeAll();

    // Abort any current processing
    if (state.currentAbortController) {
      state.currentAbortController.abort();
    }

    // Clean up intervals
    if (inactivityChecker) {
      clearInterval(inactivityChecker);
      inactivityChecker = null;
    }

    const handleExitResponse = () => {
      // Upgraded connections are owned by the parser-side server, so it has to be
      // closed too or the process would keep them alive. They are released here and
      // not at the top of the route, because the shutdown response above is written
      // over one of them. Skipping the release would leave the plain listener
      // holding their sockets until the long TLS idle window expires.
      startTlsHandle?.releaseConnections();
      tlsSideServer?.close();
      server.close(() => {
        void (async () => {
          // Update metadata one final time before exiting (with completion flag)
          try {
            const history = services.chatHistory?.getHistory();
            await updateAgentMetadata({ history, isComplete: true });
          } catch (err) {
            logger.debug(
              "Failed to update metadata (non-critical)",
              err as any,
            );
          }

          gracefulExit(0).catch((err) => {
            logger.error(`Graceful exit failed: ${formatError(err)}`);
            process.exit(1);
          });
        })();
      });
    };
    setTimeout(() => {
      handleExitResponse();
    }, 100);
  });

  // Surface body-parser failures as JSON instead of an HTML error page.
  app.use(createJsonBodyErrorHandler());

  // TLS is terminated here when a certificate/key pair was configured; otherwise
  // the server stays plain HTTP exactly as before. No second plain HTTP listener
  // is started for redirects.
  const httpsServer =
    tlsMaterial && !startTlsEnabled
      ? https.createServer(tlsMaterial.serverOptions, app)
      : null;

  // Under STARTTLS the listening socket stays plain and answers only the upgrade
  // handshake. Upgraded sockets are parsed by this dedicated server: it shares the
  // same express app and never calls listen(). Passing an already encrypted socket
  // to an https.Server would start a second handshake and fail with EPROTO.
  // Its timeouts are stated explicitly: this server arms the idle timer of the
  // socket it is handed, which shares the TCP handle that carried the upgrade, so
  // the stdlib 5s keep-alive would tear an upgraded connection down between two
  // requests and hand the client an empty response.
  const tlsSideServer = startTlsEnabled
    ? http.createServer(createTlsSideServerOptions(), app)
    : null;

  const server: http.Server =
    httpsServer ??
    (tlsSideServer
      ? http.createServer(
          createStartTlsListenerOptions(),
          createStartTlsGateHandler(({ method, path }) =>
            logger.debug(
              `Refused ${method} ${path}: this port accepts only a TLS upgrade request`,
            ),
          ),
        )
      : http.createServer(app));

  // Node answers a request it cannot parse by destroying the socket, and logs
  // nothing: from the client that looks like a connection that went silent. Both
  // stages get a handler so the error code reaches the log.
  const reportClientError = ({ stage, code }: ClientErrorInfo): void => {
    logger.debug(`HTTP client error (${stage}): ${code}`);
  };

  server.on(
    "clientError",
    createClientErrorHandler(
      startTlsEnabled
        ? "starttls-plain-stage"
        : httpsServer
          ? "tls-stage"
          : "plain-stage",
      reportClientError,
    ),
  );
  tlsSideServer?.on(
    "clientError",
    createClientErrorHandler("starttls-tls-stage", reportClientError),
  );

  // The upgrade flow is wired after the listener exists so the plain stage has
  // its header budget and timeouts.
  let startTlsHandle: StartTlsHandle | null = null;
  if (tlsSideServer && tlsMaterial) {
    startTlsHandle = attachStartTlsUpgrade({
      plainServer: server,
      tlsSideServer,
      getServerOptions: () => currentTlsOptions ?? tlsMaterial.serverOptions,
      onUpgraded: ({ protocol, alpn }) =>
        logger.debug(
          `STARTTLS upgrade completed (${protocol ?? "unknown version"}, alpn=${alpn ?? "none"})`,
        ),
      onRejected: ({ reason, detail }) =>
        logger.debug(
          `STARTTLS upgrade refused: ${reason}${detail ? ` (${detail})` : ""}`,
        ),
      onEstablishedError: ({ code }) =>
        logger.debug(`STARTTLS connection error after handshake: ${code}`),
    });
  }

  server.listen(network.port, network.host, () => {
    void (async () => {
      if (startTlsEnabled) {
        console.log(
          chalk.green(
            t(
              `STARTTLS server listening on ${formatListenUrl("http", network.host, network.port)} (plain HTTP upgrade required)`,
              `STARTTLS サーバー起動: ${formatListenUrl("http", network.host, network.port)} (平文 HTTP ではアップグレード要求が必要です)`,
            ),
          ),
        );
      } else {
        console.log(
          chalk.green(
            t(
              `Server started on ${formatListenUrl(network.scheme, network.host, network.port)}`,
              `サーバー起動: ${formatListenUrl(network.scheme, network.host, network.port)}`,
            ),
          ),
        );
      }
      console.log(chalk.dim(t("Endpoints:", "エンドポイント:")));
      console.log(
        chalk.dim(
          t(
            "  GET  /health     - Health check (no authentication)",
            "  GET  /health     - 生存確認 (認証不要)",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  GET  /state      - Get current agent state",
            "  GET  /state      - 現在のエージェント状態を取得",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  POST /message    - Send a message (body: { message: string })",
            "  POST /message    - メッセージを送信 (ボディ: { message: string })",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  POST /permission - Approve/reject tool (body: { requestId, approved })",
            "  POST /permission - ツールの承認/拒否 (ボディ: { requestId, approved })",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  POST /pause      - Pause the current agent run",
            "  POST /pause      - 現在の実行を一時停止",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  GET  /diff       - Get git diff against main branch",
            "  GET  /diff       - main ブランチとの git diff を取得",
          ),
        ),
      );
      console.log(
        chalk.dim(
          t(
            "  POST /exit       - Gracefully shut down the server",
            "  POST /exit       - サーバーを正常に停止",
          ),
        ),
      );
      if (network.pairingEnabled) {
        console.log(
          chalk.dim(
            t(
              "  POST /pair       - Trade the one-time code for a session token (TLS only)",
              "  POST /pair       - 一度きりのコードをセッショントークンへ交換 (TLS必須)",
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              "  POST /unpair     - Revoke the caller's own session",
              "  POST /unpair     - 呼び出し元自身のセッションを取り消し",
            ),
          ),
        );
      }
      if (network.apiKey) {
        console.log(
          chalk.dim(
            t(
              `\nAuthentication: required (header: Authorization: Bearer <${API_KEY_ENV_VAR}>${
                network.pairingEnabled
                  ? `, or a session token from POST ${PAIR_PATH}`
                  : ""
              })`,
              `\n認証: 必須 (ヘッダー: Authorization: Bearer <${API_KEY_ENV_VAR}>${
                network.pairingEnabled
                  ? `、または POST ${PAIR_PATH} で得るセッショントークン`
                  : ""
              })`,
            ),
          ),
        );
      } else if (network.pairingEnabled) {
        // No API key, but pairing is the credential: authentication is still
        // required, so this must not read as "open".
        console.log(
          chalk.yellow(
            t(
              `\nAuthentication: pairing only (no ${API_KEY_ENV_VAR}; obtain a session token with POST ${PAIR_PATH})`,
              `\n認証: ペアリングのみ (${API_KEY_ENV_VAR} 未設定。POST ${PAIR_PATH} でセッショントークンを取得してください)`,
            ),
          ),
        );
      } else {
        console.log(
          chalk.yellow(t("\nAuthentication: not required", "\n認証: 不要")),
        );
      }
      if (tlsMaterial) {
        console.log(
          chalk.dim(
            startTlsEnabled
              ? t(
                  `\nTransport: STARTTLS (the plaintext stage answers only the upgrade request), minimum ${MIN_TLS_VERSION} after the upgrade`,
                  `\n通信路: STARTTLS (平文段階はアップグレード要求にのみ応答)、アップグレード後は最低 ${MIN_TLS_VERSION}`,
                )
              : t(
                  `\nTransport: TLS (minimum ${MIN_TLS_VERSION}), no HTTP redirect listener`,
                  `\n通信路: TLS (最低 ${MIN_TLS_VERSION})、HTTP リダイレクト用リッスナーなし`,
                ),
          ),
        );
        console.log(
          chalk.dim(`  ${t("Certificate", "証明書")}: ${tlsMaterial.certPath}`),
        );
        console.log(
          chalk.dim(`  ${t("Private key", "秘密鍵")}: ${tlsMaterial.keyPath}`),
        );
        console.log(
          chalk.dim(
            `  ${t("Served leaf", "提供するリーフ")}: ${tlsMaterial.certificateSummary.subject}`,
          ),
        );
        console.log(
          chalk.dim(
            `  ${t("Valid to", "有効期限")}:    ${tlsMaterial.certificateSummary.expiresAt}`,
          ),
        );
        console.log(
          chalk.dim(
            t(
              "  Reload:      edited certificate/key files are picked up without a restart",
              "  再読込:      証明書/鍵のファイルを差し替えると再起動不要で反映されます",
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              "  Trust:       clients must trust the issuing CA; a self-signed certificate is not trusted by default",
              "  信頼:      クライアント側で発行元CAを信頼する必要があります (自己署名証明書は既定で信頼されません)",
            ),
          ),
        );
        if (startTlsEnabled) {
          console.log(
            chalk.dim(
              t(
                `  Upgrade:     send any request with "Connection: Upgrade" and "Upgrade: ${STARTTLS_UPGRADE_TOKEN}", then start the TLS handshake on the same socket`,
                `  アップグレード: どのリクエストでも "Connection: Upgrade" と "Upgrade: ${STARTTLS_UPGRADE_TOKEN}" を添えて送ると、同じソケット上で TLS ハンドシェイクが始まります`,
              ),
            ),
          );
        }
        if (tlsMaterial.certificateSummary.isExpired) {
          console.log(
            chalk.yellow(
              t(
                `Warning: the served certificate is already expired (${tlsMaterial.certificateSummary.expiresAt}); clients will reject the handshake.`,
                `警告: 提供する証明書は既に失効しています (${tlsMaterial.certificateSummary.expiresAt})。クライアントはハンドシェイクを拒否します。`,
              ),
            ),
          );
        }
      }
      if (pairingRegistry) {
        const issued = pairingRegistry.issue();
        // The code is a credential, so it is printed to this console and nowhere
        // else: it never goes through `logger`, which writes a retained log file.
        console.log(
          chalk.cyan(
            t(
              `\nPairing code: ${issued.displayCode}`,
              `\nペアリングコード: ${issued.displayCode}`,
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              `  Valid to:  ${issued.expiresAt} (${Math.round(pairingTtl.ttlMs / 1000)}s, ${MAX_CODE_ATTEMPTS} guesses, single use)`,
              `  有効期限:  ${issued.expiresAt} (${Math.round(pairingTtl.ttlMs / 1000)}秒、誤答${MAX_CODE_ATTEMPTS}回まで、使い捨て)`,
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              '  Use with:  POST /pair  body: { "code": "XXXX-XXXX" }  (TLS only)',
              '  使い方:    POST /pair  ボディ: { "code": "XXXX-XXXX" }  (TLS必須)',
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              `  Session:   valid until this process stops (max ${Math.round(DEFAULT_SESSION_MAX_LIFETIME_MS / 3_600_000)}h); a new pairing replaces the old session`,
              `  セッション: このプロセスが停止するまで有効 (最大${Math.round(DEFAULT_SESSION_MAX_LIFETIME_MS / 3_600_000)}時間)。新しいペアリングで既存セッションは無効になります`,
            ),
          ),
        );
        console.log(
          chalk.dim(
            t(
              "  Note:      this code is shown in this console only, and is not written to the log file",
              "  注意:      このコードは現在のコンソールにのみ表示され、ログファイルへは書かれません",
            ),
          ),
        );
        if (pairingTtl.clampedFrom !== null) {
          console.log(
            chalk.yellow(
              t(
                `Warning: ${PAIRING_TTL_ENV_VAR} was clamped from ${Math.round(pairingTtl.clampedFrom / 1000)}s to ${Math.round(pairingTtl.ttlMs / 1000)}s (max ${Math.round(MAX_PAIRING_TTL_MS / 60_000)} minutes).`,
                `警告: ${PAIRING_TTL_ENV_VAR} は ${Math.round(pairingTtl.clampedFrom / 1000)}秒から ${Math.round(pairingTtl.ttlMs / 1000)}秒へ調整されました (上限${Math.round(MAX_PAIRING_TTL_MS / 60_000)}分)。`,
              ),
            ),
          );
        }
      }
      for (const warning of network.warnings) {
        console.log(chalk.yellow(`${t("Warning:", "警告:")} ${warning}`));
      }
      console.log(
        chalk.dim(
          t(
            `\nServer will shut down after ${timeoutSeconds} seconds of inactivity`,
            `\n${timeoutSeconds}秒間無動作の場合、サーバーは自動終了します`,
          ),
        ),
      );

      // Run environment install script after server startup
      void runEnvironmentInstallSafe();

      // If initial prompt provided, queue it for processing
      const initialPrompt = prependPrompt(
        agentFileState?.agentFile?.prompt,
        actualPrompt,
      );

      if (initialPrompt) {
        const existingHistory =
          (() => {
            try {
              return services.chatHistory.getHistory();
            } catch {
              return state.session.history;
            }
          })() ?? [];

        if (shouldQueueInitialPrompt(existingHistory, initialPrompt)) {
          if (options.monitor) {
            console.log(formatServeMonitorUser(initialPrompt));
          }
          logger.info(chalk.dim("\nProcessing initial prompt..."));
          await messageQueue.enqueueMessage(initialPrompt);
          void processMessages(state, llmApi);
        } else {
          logger.info(
            chalk.dim(
              "Skipping initial prompt because existing conversation history was found.",
            ),
          );
        }
      }

      // Keep the HTTP server alive while offering the same interactive TUI as
      // the regular chat command. Non-TTY environments retain server-only mode.
      serveTuiUnmount = await startServeTui({
        session: state.session,
        onStreamStart: (controller) => {
          state.isProcessing = true;
          state.currentAbortController = controller;
          state.lastActivity = Date.now();
        },
        onStreamEnd: (controller) => {
          // Another HTTP stream may have taken ownership of the processor.
          if (state.currentAbortController !== controller) {
            return;
          }
          state.isProcessing = false;
          state.currentAbortController = null;
          state.lastActivity = Date.now();
          if (
            state.serverRunning &&
            !state.isProcessing &&
            messageQueue.getQueueLength() > 0
          ) {
            void processMessages(state, llmApi);
          }
        },
      });
    })();
  });

  // Watch the certificate files so a renewal needs no restart. Only the file names
  // are watched, and a failed reload keeps the previous context serving. This also
  // covers STARTTLS, where each new handshake reads the current options.
  if (tlsMaterial) {
    certificateWatcher = startCertificateReloadWatcher({
      paths: { certPath: tlsMaterial.certPath, keyPath: tlsMaterial.keyPath },
      applyOptions: (tlsOptions) => {
        currentTlsOptions = tlsOptions;
        if (httpsServer) {
          httpsServer.setSecureContext(tlsOptions);
        }
      },
      onReloaded: (summary) => {
        // Visible in the terminal as well as the log file: the banner promised a
        // restart is unnecessary, so the operator should see it happen.
        console.log(
          chalk.cyan(
            t(
              `TLS certificate reloaded: ${summary.subject} (expires ${summary.expiresAt})`,
              `TLS 証明書を再読込しました: ${summary.subject} (有効期限 ${summary.expiresAt})`,
            ),
          ),
        );
        logger.info(
          `TLS certificate reloaded: ${summary.subject} (expires ${summary.expiresAt})`,
        );
      },
      onReloadError: (message) => {
        console.log(
          chalk.yellow(
            t(
              `Warning: TLS certificate reload failed, continuing with the certificate already loaded. ${message}`,
              `警告: TLS 証明書の再読込に失敗したため、既に読み込んでいた証明書で継続します。${message}`,
            ),
          ),
        );
        logger.warn(
          `TLS certificate reload failed, continuing with the certificate already loaded. ${message}`,
        );
      },
    });
  }

  async function processMessages(state: ServerState, llmApi: any) {
    let processedMessage = false;
    while (state.serverRunning) {
      const queuedMessage = messageQueue.getNextMessage();
      if (!queuedMessage) {
        break;
      }

      const userMessage = queuedMessage.message;
      state.isProcessing = true;
      state.lastActivity = Date.now();
      processedMessage = true;

      // Keep the server state aligned with session/model selection made in the TUI.
      state.session = getCurrentSession();
      state.session.history = services.chatHistory.getHistory();
      const currentModelState = services.model.getState();
      state.model = currentModelState.model ?? state.model;
      const activeLlmApi = currentModelState.llmApi ?? llmApi;
      messageQueue.emit("messageProcessing", queuedMessage);

      // Add user message via ChatHistoryService (single source of truth)
      try {
        services.chatHistory.addUserMessage(userMessage);
      } catch {
        // Fallback to local array if service unavailable
        state.session.history.push({
          message: { role: "user", content: userMessage },
          contextItems: [],
        });
      }

      try {
        // Create new abort controller for this response
        state.currentAbortController = new AbortController();

        // Stream the response with interruption support
        await streamChatResponseWithInterruption(
          state,
          activeLlmApi,
          state.currentAbortController,
          () => false,
          Boolean(options.monitor),
        );

        // No direct persistence here; ChatHistoryService handles persistence when appropriate

        state.lastActivity = Date.now();

        // Update metadata after successful agent turn
        try {
          const history = services.chatHistory?.getHistory();
          await updateAgentMetadata({
            history,
            isComplete: checkAgentComplete(history),
          });
        } catch (metadataErr) {
          logger.debug(
            "Failed to update metadata after turn (non-critical)",
            metadataErr as any,
          );
        }
      } catch (e: any) {
        if (e.name === "AbortError") {
          logger.debug("Response interrupted");
          if (options.monitor) {
            console.log(formatServeMonitorSystem("Response interrupted"));
          }
          removePartialAssistantMessage(state.session.history);
        } else {
          logger.error(`Error: ${formatError(e)}`);
          if (options.monitor) {
            console.log(formatServeMonitorSystem(`Error: ${formatError(e)}`));
          }

          // Add error message via ChatHistoryService
          const errorMessage = `Error: ${formatError(e)}`;
          try {
            services.chatHistory.addAssistantMessage(errorMessage);
          } catch {
            state.session.history.push({
              message: { role: "assistant", content: errorMessage },
              contextItems: [],
            });
          }

          // Report failure to control plane (retries exhausted or non-retryable error)
          try {
            await reportFailureTool.run({
              errorMessage: formatError(e),
            });
          } catch (reportError) {
            logger.error(
              `Failed to report agent failure: ${formatError(reportError)}`,
            );
            // Don't block on reporting failure
          }
        }
      } finally {
        state.currentAbortController = null;
        state.isProcessing = false;
        messageQueue.emit("messageProcessed", queuedMessage);
      }
    }

    if (
      processedMessage &&
      state.serverRunning &&
      messageQueue.getQueueLength() === 0
    ) {
      await storageSyncService.markAgentStatusUnread();
    }
  }

  // Check for inactivity and shutdown
  inactivityChecker = setInterval(() => {
    if (!state.isProcessing && Date.now() - state.lastActivity > timeoutMs) {
      console.log(
        chalk.yellow(
          t(
            `\nShutting down due to ${timeoutSeconds} seconds of inactivity`,
            `\n${timeoutSeconds}秒間の無動作により停止します`,
          ),
        ),
      );
      state.serverRunning = false;
      stopServeTui();
      stopStorageSync();
      stopCertificateWatcher();
      startTlsHandle?.close();
      startTlsHandle?.releaseConnections();
      pairingRegistry?.revokeAll();
      // Upgraded connections belong to the parser-side server, so it closes too.
      tlsSideServer?.close();
      server.close(() => {
        void (async () => {
          // Update metadata one final time before exiting (with completion flag)
          try {
            const history = services.chatHistory?.getHistory();
            await updateAgentMetadata({ history, isComplete: true });
          } catch (err) {
            logger.debug(
              "Failed to update metadata (non-critical)",
              err as any,
            );
          }

          gracefulExit(0).catch((err) => {
            logger.error(`Graceful exit failed: ${formatError(err)}`);
            process.exit(1);
          });
        })();
      });
      if (inactivityChecker) {
        clearInterval(inactivityChecker);
        inactivityChecker = null;
      }
    }
  }, 1000);

  // Handle graceful shutdown
  process.on("SIGINT", () => {
    console.log(
      chalk.yellow(t("\nShutting down server...", "\nサーバーを停止します...")),
    );
    state.serverRunning = false;
    stopServeTui();
    stopStorageSync();
    stopCertificateWatcher();
    startTlsHandle?.close();
    startTlsHandle?.releaseConnections();
    pairingRegistry?.revokeAll();
    // Upgraded connections belong to the parser-side server, so it closes too.
    tlsSideServer?.close();
    if (inactivityChecker) {
      clearInterval(inactivityChecker);
      inactivityChecker = null;
    }
    server.close(() => {
      void (async () => {
        // Update metadata one final time before exiting (with completion flag)
        try {
          const history = services.chatHistory?.getHistory();
          await updateAgentMetadata({ history, isComplete: true });
        } catch (err) {
          logger.debug("Failed to update metadata (non-critical)", err as any);
        }

        gracefulExit(0).catch((err) => {
          logger.error(`Graceful exit failed: ${formatError(err)}`);
          process.exit(1);
        });
      })();
    });
  });
}
