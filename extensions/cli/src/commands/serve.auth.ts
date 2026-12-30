// File name: serve.auth.ts
// © 2026 Schwarzemona All rights reserved.
import crypto from "crypto";

import { t } from "../i18n.js";

import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type RequestHandler,
  type Response,
} from "express";

/**
 * Network binding, transport and authentication controls for the `cn serve`
 * HTTP/HTTPS server.
 *
 * This module deliberately avoids importing `core` or the CLI service
 * container, so the security-relevant logic (bind address resolution, API key
 * handling, bearer authentication, rate limiting, plain-HTTP policy) can be
 * unit tested without pulling in the whole core dependency tree.
 */

/** Environment variable carrying the serve API key. Never a CLI flag. */
export const API_KEY_ENV_VAR = "CONTINUE_SERVE_API_KEY";

/** Default bind address: loopback only, so a plain `cn serve` stays local. */
export const DEFAULT_HOST = "127.0.0.1";

/** Default port, unchanged from the pre-auth behaviour of `cn serve`. */
export const DEFAULT_PORT = 8000;

/** The health endpoint is the only route that never requires authentication. */
export const HEALTH_PATH = "/health";

/**
 * Pairing routes. `POST /pair` is exempt from the bearer gate because the
 * pairing code *is* the credential; `POST /unpair` stays behind the gate.
 */
export const PAIR_PATH = "/pair";
export const UNPAIR_PATH = "/unpair";

/**
 * Upper bound for JSON request bodies. The express default is 100kb, which is
 * tight for pasted code blocks; 1mb still blocks abusive payloads.
 */
export const JSON_BODY_LIMIT = "1mb";

/** Stable machine-readable error codes. Never carry secret material. */
export const UNAUTHORIZED_ERROR = "unauthorized";
export const TOO_MANY_REQUESTS_ERROR = "too_many_requests";
export const PAYLOAD_TOO_LARGE_ERROR = "payload_too_large";
export const INVALID_JSON_ERROR = "invalid_json";

/** Bearer-token failure budget per client address. */
export const DEFAULT_RATE_LIMIT: ServeRateLimit = {
  windowMs: 60_000,
  maxFailures: 10,
};

/** Upper bound on tracked client addresses, to keep memory use bounded. */
const MAX_TRACKED_ADDRESSES = 4096;

/**
 * Cap on the bytes discarded from a refused request. Boundless draining would
 * let an abusive stream pin the connection open indefinitely.
 */
export const MAX_REJECTED_BODY_DRAIN_BYTES = 8 * 1024 * 1024;

/**
 * Upper bound on how long a rejection may wait for the upload to finish before
 * the error response goes out anyway (best effort for a stalled client).
 */
export const REJECTED_BODY_DRAIN_TIMEOUT_MS = 2_000;

/**
 * Answer a refused request only after the remainder of its body has been read
 * and discarded (the request is never parsed).
 *
 * Node tears a `connection: close` socket down right after flushing the last
 * response. If the client is still streaming, the OS turns that teardown into a
 * reset -- which also discards the 401/413 we just wrote -- and the client sees
 * ECONNRESET instead of the JSON error. Draining first makes the close
 * graceful and the response reliably deliverable; on keep-alive sockets Node
 * already defers the next parse until the body ends, so ordering there is a
 * no-op. A stalled client is cut off after `REJECTED_BODY_DRAIN_TIMEOUT_MS`.
 */
function respondAfterDrainingBody(
  req: Request,
  res: Response,
  respond: () => void,
): void {
  if (req.complete || req.readableEnded || req.destroyed) {
    respond();
    return;
  }

  let replied = false;
  const respondOnce = (): void => {
    if (replied) {
      return;
    }
    replied = true;
    clearTimeout(timer);
    respond();
  };

  const timer = setTimeout(respondOnce, REJECTED_BODY_DRAIN_TIMEOUT_MS);
  timer.unref();

  let discardedBytes = 0;
  req.on("data", (chunk: Buffer) => {
    discardedBytes += chunk.length;
    if (discardedBytes > MAX_REJECTED_BODY_DRAIN_BYTES) {
      // A runaway stream: give up on it. ('close' delivers the response.)
      req.destroy();
    }
  });
  req.once("end", respondOnce);
  req.once("close", respondOnce);
  req.resume();
}

/** Raised when the requested bind address/API key combination is unsafe. */
export class ServeConfigurationError extends Error {}

/** How the listener establishes transport security. */
export enum ServeTransport {
  /** Plain HTTP only. Credentials travel in clear text, so this is restricted. */
  PlainHttp = "plain-http",
  /** The listener terminates TLS itself (existing `--tls-cert`/`--tls-key` mode). */
  DirectTls = "direct-tls",
  /** Plain listener that accepts only an upgrade request, then switches to TLS. */
  StartTls = "start-tls",
}

export interface ServeNetworkFlags {
  /** Raw `--host` value, if provided. */
  host?: string;
  /** Raw `--port` value, if provided. */
  port?: string | number;
  /**
   * Whether the listener itself terminates TLS. The paths themselves are
   * resolved by `serve.tls.ts`; this module only needs to know if the socket
   * will be HTTPS. With `--starttls` this stays false, because the listener is
   * plain HTTP until the upgrade completes (the TLS requirement is then
   * satisfied by `startTls`).
   */
  tlsConfigured?: boolean;
  /** `--starttls` / `CONTINUE_SERVE_STARTTLS`: upgrade-in-place transport. */
  startTls?: boolean;
  /** `--pairing` / `CONTINUE_SERVE_PAIRING`: one-time pairing codes. */
  pairingEnabled?: boolean;
  /** `--allow-insecure-http`: opt-in to plain HTTP on a non-loopback bind. */
  allowInsecureHttp?: boolean;
}

export interface ResolvedServeNetwork {
  /** Host passed to `server.listen()` ("" means "all interfaces"). */
  host: string;
  /** Port passed to `server.listen()`. */
  port: number;
  /** API key read from the environment, or null when unset/blank. */
  apiKey: string | null;
  /** Whether the resolved host is a loopback address. */
  isLoopback: boolean;
  /** Whether the listener terminates TLS (drives the `http`/`https` scheme). */
  isSecure: boolean;
  /** How transport security is provided, for banners and policy checks. */
  transport: ServeTransport;
  /** Whether pairing codes are enabled for this run. */
  pairingEnabled: boolean;
  /** URL scheme matching the real listener, for startup and diagnostics. */
  scheme: "http" | "https";
  /** Operator-facing warnings to print at startup (no secrets). */
  warnings: string[];
}

export interface ServeRateLimit {
  /** Sliding window length in milliseconds. */
  windowMs: number;
  /** Authentication failures allowed for one address within the window. */
  maxFailures: number;
}

export interface AuthFailureInfo {
  method: string;
  path: string;
  /** Failure count for this address inside the current window. */
  failures: number;
}

/**
 * Sink for authentication-failure diagnostics. The caller decides how to log,
 * and only non-sensitive fields are ever handed over.
 */
export type AuthFailureReporter = (info: AuthFailureInfo) => void;

/**
 * Normalizes a user-supplied host. `undefined` falls back to loopback, while an
 * explicitly empty string keeps express/node's "all interfaces" semantics.
 */
export function normalizeServeHost(raw: string | undefined): string {
  if (raw === undefined) {
    return DEFAULT_HOST;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** True for addresses that are only reachable from the local machine. */
export function isLoopbackHost(host: string): boolean {
  const normalized = normalizeServeHost(host);

  if (
    normalized === "localhost" ||
    normalized === "ip6-localhost" ||
    normalized === "ip6-loopback" ||
    normalized === "::1"
  ) {
    return true;
  }

  // The whole 127.0.0.0/8 range is loopback, and ::ffff:127.0.0.0/104 is its
  // IPv4-mapped IPv6 form.
  return (
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized) ||
    /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)
  );
}

/** Validates a `--port` value, falling back to the default when unset. */
export function parseServePort(raw: string | number | undefined): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_PORT;
  }

  const value =
    typeof raw === "number"
      ? raw
      : /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;

  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ServeConfigurationError(
      t(
        `Invalid --port value "${String(raw)}": expected an integer between 1 and 65535.`,
        `--port の値 "${String(raw)}" が不正です: 1 から 65535 の整数を指定してください。`,
      ),
    );
  }

  return value;
}

/**
 * Reads the API key from the environment. Blank values are treated as unset so
 * an accidentally empty variable does not create an unreachable server.
 */
export function readServeApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env[API_KEY_ENV_VAR];
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Request headers for clients calling a protected `cn serve`. The key comes from
 * the same environment variable the server reads, so no token is ever passed as
 * a command-line argument. Returns an empty object when the key is unset.
 */
export function bearerAuthHeaders(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const apiKey = readServeApiKey(env);
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/**
 * Resolves the listen configuration and refuses unsafe combinations:
 *
 * - API key set: authentication required for every bind address.
 * - No API key + loopback: allowed, with a startup warning.
 * - No API key + non-loopback: refused, because every endpoint would be
 *   reachable unauthenticated by anyone on the network.
 * - Plain HTTP + non-loopback: refused unless `--allow-insecure-http` is given,
 *   because the bearer token and the whole conversation would travel in clear
 *   text. Loopback keeps plain HTTP working exactly as before.
 */
export function resolveServeNetwork(
  flags: ServeNetworkFlags,
  env: Record<string, string | undefined> = process.env,
): ResolvedServeNetwork {
  const host = normalizeServeHost(flags.host);
  const port = parseServePort(flags.port);
  const apiKey = readServeApiKey(env);
  const isLoopback = isLoopbackHost(host);
  const isSecure = flags.tlsConfigured === true;
  const startTls = flags.startTls === true;
  const pairingEnabled = flags.pairingEnabled === true;
  const allowInsecureHttp = flags.allowInsecureHttp === true;
  const warnings: string[] = [];

  const transport = startTls
    ? ServeTransport.StartTls
    : isSecure
      ? ServeTransport.DirectTls
      : ServeTransport.PlainHttp;
  // STARTTLS protects every request that is actually served: the plaintext
  // stage answers nothing but the upgrade handshake.
  const isTransportProtected = isSecure || startTls;
  const credentialConfigured = apiKey !== null || pairingEnabled;

  if (startTls && allowInsecureHttp) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: --starttls and --allow-insecure-http contradict each other. ` +
          `STARTTLS never serves plain HTTP (every plaintext request is refused with 426), so the ` +
          `plain-HTTP opt-in has nothing to allow. Drop one of the two flags.`,
        `起動を拒否します: --starttls と --allow-insecure-http は互いに矛盾します。` +
          `STARTTLS は平文 HTTP を一切提供しません (平文の要求はすべて 426 で拒否されるため)、` +
          `平文オプトインには許可する対象が存在しません。どちらか一方を外してください。`,
      ),
    );
  }

  if (!credentialConfigured && !isLoopback) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: neither ${API_KEY_ENV_VAR} nor pairing (--pairing) is configured, so every endpoint would be unauthenticated, ` +
          `but the server would listen on "${host}:${port}" which is reachable outside this machine. ` +
          `Set ${API_KEY_ENV_VAR} to a long random value, enable --pairing, or bind to the loopback address (${DEFAULT_HOST}) instead.`,
        `起動を拒否します: ${API_KEY_ENV_VAR} もペアリング (--pairing) も設定されていないため全エンドポイントが無認証になる上、` +
          `"${host}:${port}" はこのマシン外から到達できます。` +
          `${API_KEY_ENV_VAR} に長いランダム値を設定するか、--pairing を有効にするか、ループバックアドレス (${DEFAULT_HOST}) へバインドしてください。`,
      ),
    );
  }

  if (!isTransportProtected && !isLoopback && !allowInsecureHttp) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: the server would listen on "${host}:${port}" outside the loopback over plain HTTP, ` +
          `which exposes the ${API_KEY_ENV_VAR} bearer token and every message in clear text. ` +
          `Enable TLS with --tls-cert/--tls-key (or CONTINUE_SERVE_TLS_CERT/CONTINUE_SERVE_TLS_KEY), use --starttls to upgrade the same port, or pass ` +
          `--allow-insecure-http if you accept serving plain HTTP to other machines.`,
        `起動を拒否します: "${host}:${port}" はループバック外で平文 HTTP となるため、` +
          `${API_KEY_ENV_VAR} の Bearer トークンと全メッセージが平文で流れます。` +
          `--tls-cert/--tls-key (または CONTINUE_SERVE_TLS_CERT/CONTINUE_SERVE_TLS_KEY) で TLS を有効にするか、` +
          `--starttls で同じポートを TLS へアップグレードするか、他のマシンへ平文 HTTP を提供することに同意する場合のみ --allow-insecure-http を付けてください。`,
      ),
    );
  }

  if (!apiKey && !pairingEnabled) {
    warnings.push(
      t(
        `Authentication is DISABLED because ${API_KEY_ENV_VAR} is not set. Anyone able to reach ${formatListenUrl(schemeOf(isSecure), host, port)} can send messages and approve tools.`,
        `${API_KEY_ENV_VAR} が未設定のため、認証は【無効】です。${formatListenUrl(schemeOf(isSecure), host, port)} に到達できる相手は誰でもメッセージ送信とツール承認ができます。`,
      ),
    );
  }

  if (pairingEnabled && apiKey === null) {
    warnings.push(
      t(
        `No ${API_KEY_ENV_VAR} is set, so only clients that complete POST ${PAIR_PATH} with the startup code will be accepted. A paired session stays valid until this process stops (capped at 12 hours).`,
        `${API_KEY_ENV_VAR} が未設定のため、起動時に表示されるコードで POST ${PAIR_PATH} を完了したクライアントだけが受け入れられます。ペアリング済みセッションはこのプロセスが停止するまで有効です (上限12時間)。`,
      ),
    );
  }

  if (pairingEnabled && !isTransportProtected) {
    warnings.push(
      t(
        `Pairing is enabled while the transport is plain HTTP, so POST ${PAIR_PATH} is refused on every connection: pairing codes are only accepted over TLS. Use --tls-cert/--tls-key or --starttls to make pairing usable.`,
        `ペアリングは有効ですが通信路が平文 HTTP のため、POST ${PAIR_PATH} はすべての接続で拒否されます (ペアリングコードは TLS 上でしか受け付けられません)。--tls-cert/--tls-key または --starttls を付けて TLS を有効にしてください。`,
      ),
    );
  }

  if (startTls) {
    warnings.push(
      t(
        `STARTTLS is enabled: ${formatListenUrl("http", host, port)} accepts only an upgrade request and then serves TLS on the same port (there is no plain HTTP service, and no HTTP redirect listener). The upgrade handshake itself is visible on the network, so STARTTLS alone does not authenticate the path - nothing sensitive is sent before TLS is established, and clients should treat a refused upgrade as a failure.`,
        `STARTTLS が有効です: ${formatListenUrl("http", host, port)} はアップグレード要求だけを受理し、同じポートで TLS を提供します (平文 HTTP のサービスも HTTP リダイレクト用リッスナーもありません)。アップグレード要求そのものはネットワーク上に見えるため、STARTTLS だけで経路を認証するわけではありません。TLS 確立前に機微な情報は送られず、クライアントは拒否されたアップグレードを失敗として扱ってください。`,
      ),
    );
  }

  if (!isLoopback && !isTransportProtected) {
    warnings.push(
      t(
        `INSECURE: --allow-insecure-http was given, so ${formatListenUrl("http", host, port)} is reachable outside this machine over plain HTTP. The API key and all traffic travel in clear text and can be captured by anyone on the path. Prefer TLS (--tls-cert/--tls-key) or a TLS-terminating tunnel.`,
        `危険: --allow-insecure-http が指定されたため、${formatListenUrl("http", host, port)} はこのマシン外から平文 HTTP で到達できます。APIキーと全通信は平文で、経路上の誰でも傍受できます。TLS (--tls-cert/--tls-key) または TLS を終端するトンネルをご利用ください。`,
      ),
    );
  }

  if (!isLoopback && isTransportProtected) {
    warnings.push(
      t(
        `Listening on the non-loopback address "${host}" over ${startTls ? "STARTTLS" : "HTTPS"}: anyone who can reach port ${port} and presents the API key or a paired session token can drive this agent and run tools. Keep the port firewalled and the credentials secret.`,
        `ループバック外アドレス "${host}" で ${startTls ? "STARTTLS" : "HTTPS"} により待ち受けます: ポート ${port} に到達でき、APIキーまたはペアリング済みセッショントークンを提示した相手は、このエージェントを操作してツールを実行できます。ポートをファイアウォールで守り、資格情報を秘密にしてください。`,
      ),
    );
  }

  return {
    host,
    port,
    apiKey,
    isLoopback,
    isSecure,
    transport,
    pairingEnabled,
    scheme: schemeOf(isSecure),
    warnings,
  };
}

/** Scheme matching the TLS configuration. */
function schemeOf(isSecure: boolean): "http" | "https" {
  return isSecure ? "https" : "http";
}

/** Full "scheme://host:port" for messages, matching the real bind. */
export function formatListenUrl(
  scheme: "http" | "https",
  host: string,
  port: number,
): string {
  return `${scheme}://${formatListenAddress(host, port)}`;
}

/** Human readable "host:port" for startup messages, matching the real bind. */
export function formatListenAddress(host: string, port: number): string {
  const normalized = normalizeServeHost(host);
  const displayHost =
    normalized === ""
      ? "0.0.0.0"
      : normalized.includes(":")
        ? `[${normalized}]`
        : normalized;
  return `${displayHost}:${port}`;
}

/**
 * Compares two secrets in constant time. Hashing both sides first avoids the
 * length-dependent early exit (and the exception) that a raw
 * `timingSafeEqual` comparison would have.
 */
export function timingSafeEquals(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Extracts the bearer token from an `Authorization` header, or null when the
 * header is missing or malformed.
 */
export function extractBearerToken(header: unknown): string | null {
  if (typeof header !== "string") {
    return null;
  }

  // RFC 6750: the scheme is case-insensitive and separated by whitespace.
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!match) {
    return null;
  }

  return match[1] ?? null;
}

export interface FailureTracker {
  /** Blocked state for an address, or null when still allowed. */
  isBlocked: (key: string) => { retryAfterSeconds: number } | null;
  /** Records one authentication failure and returns the count in window. */
  recordFailure: (key: string) => number;
  /** Current failure count for an address inside the window. */
  failureCount: (key: string) => number;
}

/**
 * In-memory sliding-window failure tracker. Kept dependency free on purpose:
 * a single-process CLI does not need an external store, and the counters only
 * grow while authentication is actually failing.
 */
export function createFailureTracker(limit: ServeRateLimit): FailureTracker {
  const failures = new Map<string, number[]>();
  const threshold = Math.max(1, limit.maxFailures);

  const recentFailures = (key: string, now: number): number[] => {
    const timestamps = failures.get(key);
    if (!timestamps || timestamps.length === 0) {
      failures.delete(key);
      return [];
    }

    const fresh = timestamps.filter((at) => now - at < limit.windowMs);
    if (fresh.length === 0) {
      failures.delete(key);
    } else {
      failures.set(key, fresh);
    }
    return fresh;
  };

  const pruneStale = (now: number): void => {
    for (const key of Array.from(failures.keys())) {
      recentFailures(key, now);
    }
  };

  return {
    isBlocked(key) {
      const now = Date.now();
      const fresh = recentFailures(key, now);
      if (fresh.length < threshold) {
        return null;
      }

      const retryAfterMs = Math.max(fresh[0] + limit.windowMs - now, 1000);
      return { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
    },

    recordFailure(key) {
      const now = Date.now();
      if (failures.size >= MAX_TRACKED_ADDRESSES) {
        pruneStale(now);
      }

      const fresh = recentFailures(key, now);
      fresh.push(now);
      failures.set(key, fresh);
      return fresh.length;
    },

    failureCount(key) {
      return recentFailures(key, Date.now()).length;
    },
  };
}

export interface BearerAuthOptions {
  /** API key to require, or null when no key is configured. */
  apiKey: string | null;
  /**
   * Optional verifier for pairing session tokens. When supplied, a valid session
   * token is accepted in place of the API key, and authentication stays
   * required even if no API key is configured.
   */
  sessionVerifier?: (token: string) => boolean;
  /** Failure budget, or null to disable rate limiting. */
  rateLimit?: ServeRateLimit | null;
  /** Optional diagnostics sink; receives no secret material. */
  onAuthFailure?: AuthFailureReporter;
}

/**
 * Bearer-token gate for every route except the health endpoint and `POST /pair`
 * (whose pairing code *is* its credential, and which has its own guards).
 *
 * A token is accepted when it matches the configured API key or a live pairing
 * session. Authentication is skipped only when neither credential exists, and
 * `resolveServeNetwork` guarantees that case happens on a loopback bind only.
 */
export function createBearerAuthMiddleware(
  options: BearerAuthOptions,
): RequestHandler {
  const {
    apiKey,
    sessionVerifier,
    rateLimit = DEFAULT_RATE_LIMIT,
    onAuthFailure,
  } = options;
  const tracker = rateLimit === null ? null : createFailureTracker(rateLimit);
  const hasSessionVerifier = typeof sessionVerifier === "function";
  const authRequired = apiKey !== null || hasSessionVerifier;

  return (req: Request, res: Response, next) => {
    if (req.path === HEALTH_PATH || req.path === PAIR_PATH || !authRequired) {
      next();
      return;
    }

    // `trust proxy` is left disabled, so req.ip is the real socket address and
    // cannot be spoofed through X-Forwarded-For.
    const address = req.ip ?? "unknown-address";

    if (tracker) {
      const blocked = tracker.isBlocked(address);
      if (blocked) {
        respondAfterDrainingBody(req, res, () => {
          res.setHeader("Retry-After", String(blocked.retryAfterSeconds));
          res.status(429).json({ error: TOO_MANY_REQUESTS_ERROR });
        });
        return;
      }
    }

    const token = extractBearerToken(req.headers.authorization);
    const apiKeyMatches =
      apiKey !== null && token !== null && timingSafeEquals(token, apiKey);
    const sessionMatches =
      token !== null && hasSessionVerifier && sessionVerifier(token);

    if (token === null || (!apiKeyMatches && !sessionMatches)) {
      const failures = tracker ? tracker.recordFailure(address) : 0;
      onAuthFailure?.({
        method: req.method,
        path: req.path,
        failures,
      });
      respondAfterDrainingBody(req, res, () => {
        res.setHeader("WWW-Authenticate", "Bearer");
        res.status(401).json({ error: UNAUTHORIZED_ERROR });
      });
      return;
    }

    next();
  };
}

/** Liveness probe used to separate routing problems from auth problems. */
export function createHealthHandler(): RequestHandler {
  return (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  };
}

export interface ServeHttpGuardOptions {
  apiKey: string | null;
  /** Accepts a pairing session token in place of the API key. */
  sessionVerifier?: (token: string) => boolean;
  rateLimit?: ServeRateLimit | null;
  onAuthFailure?: AuthFailureReporter;
}

/**
 * Applies the shared HTTP hardening to a `cn serve` express app: the
 * unauthenticated health route, the bearer-token gate, then the JSON body size
 * limit. Register application routes *after* calling this so they are protected.
 * `POST /pair` is exempt inside the gate, because the pairing code is its own
 * credential and the route carries its own guards.
 */
export function applyServeHttpGuard(
  app: Express,
  options: ServeHttpGuardOptions,
): void {
  app.disable("x-powered-by");
  app.get(HEALTH_PATH, createHealthHandler());
  // Authentication runs before body parsing so rejected requests never get
  // parsed, and always answer 401 rather than a body-size error.
  app.use(
    createBearerAuthMiddleware({
      apiKey: options.apiKey,
      sessionVerifier: options.sessionVerifier,
      rateLimit: options.rateLimit,
      onAuthFailure: options.onAuthFailure,
    }),
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
}

/**
 * Turns body-parser failures into the same JSON error shape as the rest of the
 * API instead of express' HTML error page. Anything else is passed through.
 */
export function createJsonBodyErrorHandler(): ErrorRequestHandler {
  return (err: unknown, req: Request, res: Response, next) => {
    const type =
      typeof err === "object" && err !== null
        ? (err as { type?: unknown }).type
        : undefined;

    if (type === "entity.too.large") {
      // raw-body stopped reading at the limit; the remainder is still in flight.
      respondAfterDrainingBody(req, res, () => {
        res.status(413).json({ error: PAYLOAD_TOO_LARGE_ERROR });
      });
      return;
    }

    if (type === "entity.parse.failed") {
      res.status(400).json({ error: INVALID_JSON_ERROR });
      return;
    }

    next(err);
  };
}
