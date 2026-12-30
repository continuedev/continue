// File name: serve.starttls.ts
// © 2026 Schwarzemona All rights reserved.
import type { ServerOptions as HttpServerOptions, IncomingMessage } from "http";
import http from "http";
import net from "net";
import type { Duplex } from "stream";
import type { SecureContextOptions } from "tls";
import tls from "tls";

import { t } from "../i18n.js";
import { ServeConfigurationError } from "./serve.auth.js";
import { nodeErrorCode } from "./serve.httpErrors.js";
import {
  MIN_TLS_VERSION,
  TLS_CERT_ENV_VAR,
  TLS_KEY_ENV_VAR,
  type ServeTlsPaths,
} from "./serve.tls.js";

/**
 * STARTTLS-style upgrade for the `cn serve` listener.
 *
 * The port starts as plain HTTP and accepts *only* an upgrade request. Once the
 * upgrade is granted, the very same TCP connection is wrapped in a server-side
 * `tls.TLSSocket`, and the resulting socket is handed to a dedicated
 * `http.Server` that shares the application's request handler. Everything after
 * the handshake is ordinary HTTP/1.1 over TLS: the same routes, the same bearer
 * gate, the same body limits.
 *
 * The plaintext stage never carries credentials and never reaches the
 * application, so nothing session-bearing can be read or stripped there. Note
 * that STARTTLS on its own does not authenticate the path: an on-path attacker
 * can refuse the upgrade, which is exactly why the plaintext stage answers only
 * `426 Upgrade Required` and why secrets are handled after TLS.
 */

/** Environment variable enabling STARTTLS (`--starttls` wins over this). */
export const STARTTLS_ENV_VAR = "CONTINUE_SERVE_STARTTLS";

/** The only `Upgrade` token this server grants. */
export const STARTTLS_UPGRADE_TOKEN = "TLS/1.2";

/** Protocol negotiated after the upgrade. */
export const STARTTLS_ALPN_PROTOCOL = "http/1.1";

/** Machine-readable error code for the plaintext stage. */
export const UPGRADE_REQUIRED_ERROR = "upgrade_required";

/** Time allowed for the TLS handshake after the 101 response. */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * How long a plain connection may stay idle before it has sent an upgrade
 * request. Generous enough for a slow client, short enough that a scanner
 * cannot hold sockets open.
 */
export const DEFAULT_PRE_UPGRADE_IDLE_TIMEOUT_MS = 15_000;

/**
 * Header budget for the plaintext stage. An upgrade request is a handful of
 * short headers, so it is capped far below the TLS side's default.
 */
export const MAX_UPGRADE_HEADER_BYTES = 8 * 1024;

/**
 * Idle budget for an upgraded, keep-alive connection between requests.
 *
 * The parser-side `http.Server` arms this timer on the socket it is handed, and
 * that socket shares the TCP handle which carried the upgrade, so the value
 * applies to the upgraded connection itself. Left at the stdlib default of 5s, the
 * connection is torn down a few seconds after a response - shorter than the gap
 * between two requests - and the next request on it comes back empty.
 */
export const DEFAULT_TLS_SIDE_KEEP_ALIVE_TIMEOUT_MS = 65_000;

/**
 * Header budget for upgraded connections. Kept above the idle window, matching
 * the ordering Node itself uses for its defaults.
 */
export const DEFAULT_TLS_SIDE_HEADERS_TIMEOUT_MS = 70_000;

/**
 * Wall-clock bound for one request on an upgraded connection. Same value as the
 * stdlib default; it is spelled out here so the TLS stage has no implicit
 * timeouts left.
 */
export const DEFAULT_TLS_SIDE_REQUEST_TIMEOUT_MS = 300_000;

export interface TlsSideTimeouts {
  keepAliveTimeoutMs?: number;
  headersTimeoutMs?: number;
  requestTimeoutMs?: number;
}

/**
 * Options for the parser-side `http.Server` that receives upgraded sockets. It
 * never calls `listen()`, yet Node still drives the socket timeouts from these
 * values, so they have to be stated instead of inherited from the defaults.
 */
export function createTlsSideServerOptions(
  timeouts: TlsSideTimeouts = {},
): HttpServerOptions {
  const keepAliveTimeout = Math.max(
    timeouts.keepAliveTimeoutMs ?? DEFAULT_TLS_SIDE_KEEP_ALIVE_TIMEOUT_MS,
    1_000,
  );
  return {
    keepAliveTimeout,
    headersTimeout: Math.max(
      timeouts.headersTimeoutMs ?? DEFAULT_TLS_SIDE_HEADERS_TIMEOUT_MS,
      keepAliveTimeout,
    ),
    requestTimeout: Math.max(
      timeouts.requestTimeoutMs ?? DEFAULT_TLS_SIDE_REQUEST_TIMEOUT_MS,
      1_000,
    ),
  };
}

/** Reads `--starttls` / `CONTINUE_SERVE_STARTTLS`. The flag wins. */
export function readStartTlsFlag(
  flags: { starttls?: boolean },
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (flags.starttls === true) {
    return true;
  }

  const raw = env[STARTTLS_ENV_VAR];
  if (typeof raw !== "string") {
    return false;
  }
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

/**
 * STARTTLS still terminates TLS itself, so a certificate and key are required.
 * The pair is resolved by `serve.tls.ts`; this only refuses the missing case.
 */
export function requireStartTlsPaths(
  paths: ServeTlsPaths | null,
): ServeTlsPaths {
  if (paths) {
    return paths;
  }

  throw new ServeConfigurationError(
    t(
      `Refusing to start: STARTTLS was requested but no TLS material was configured. ` +
        `Pass --tls-cert <path> and --tls-key <path> (or ${TLS_CERT_ENV_VAR}/${TLS_KEY_ENV_VAR}); ` +
        `the upgrade handshake uses the same certificate pair. ` +
        `The server does not fall back to serving plain HTTP.`,
      `起動を拒否します: STARTTLS が指定されましたが TLS の材料が設定されていません。` +
        `--tls-cert <path> と --tls-key <path> (または ${TLS_CERT_ENV_VAR}/${TLS_KEY_ENV_VAR}) を指定してください。` +
        `アップグレード後のハンドシェイクは同じ証明書ペアを使います。` +
        `サーバーが平文 HTTP の提供へ降格することはありません。`,
    ),
  );
}

/** Server options for a plain listener that only ever sees upgrade requests. */
export function createStartTlsListenerOptions(
  preUpgradeIdleTimeoutMs = DEFAULT_PRE_UPGRADE_IDLE_TIMEOUT_MS,
): HttpServerOptions {
  return {
    maxHeaderSize: MAX_UPGRADE_HEADER_BYTES,
    // A client that connects and says nothing gets dropped; the header budget
    // above already bounds a single request's size.
    keepAliveTimeout: Math.max(preUpgradeIdleTimeoutMs, 1000),
    headersTimeout: Math.max(preUpgradeIdleTimeoutMs, 1000),
  };
}

/** True when the request asks for the TLS upgrade this server supports. */
export function isTlsUpgradeRequest(req: IncomingMessage): boolean {
  const upgrade = req.headers.upgrade;
  if (typeof upgrade !== "string") {
    return false;
  }

  // Node only emits the `upgrade` event when `Connection: upgrade` was present,
  // so the version token is all that still has to match.
  return upgrade.trim().toLowerCase() === STARTTLS_UPGRADE_TOKEN.toLowerCase();
}

export function createUpgradeRequiredBody(): string {
  return JSON.stringify({ error: UPGRADE_REQUIRED_ERROR });
}

/**
 * Plaintext-stage handler: any request that is not an upgrade attempt is
 * refused without touching the application, so no session state, message queue
 * or credential handling happens over plaintext.
 */
export function createStartTlsGateHandler(
  onRejected?: (info: { method: string; path: string }) => void,
): (req: IncomingMessage, res: http.ServerResponse) => void {
  return (req, res) => {
    onRejected?.({ method: req.method ?? "UNKNOWN", path: req.url ?? "/" });

    const body = createUpgradeRequiredBody();
    res.writeHead(426, {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body, "utf8")),
      connection: "close",
    });
    res.end(body);
  };
}

/** The 101 that tells the client to start the TLS handshake on this socket. */
export function createSwitchingProtocolsResponse(): string {
  return (
    "HTTP/1.1 101 Switching Protocols\r\n" +
    `Upgrade: ${STARTTLS_UPGRADE_TOKEN}\r\n` +
    "Connection: Upgrade\r\n" +
    "\r\n"
  );
}

export type StartTlsRejectionReason =
  | "not-tls-upgrade"
  | "handshake-timeout"
  | "handshake-failed"
  | "head-not-requeued"
  | "not-a-tcp-socket";

export interface StartTlsAttachOptions {
  /** The listening plain HTTP server that owns the port. */
  plainServer: http.Server;
  /**
   * Parser host for upgraded sockets. It must never be passed to `listen()`:
   * handing an already-encrypted socket to an `https.Server` would start a
   * second handshake and fail with `EPROTO`.
   */
  tlsSideServer: http.Server;
  /** Current TLS options, so a renewed certificate is used by the next handshake. */
  getServerOptions: () => SecureContextOptions;
  handshakeTimeoutMs?: number;
  preUpgradeIdleTimeoutMs?: number;
  /** Diagnostics after a successful handshake. Contains no secrets. */
  onUpgraded?: (info: { protocol: string | null; alpn: string | null }) => void;
  /** Diagnostics for refused upgrades and failed handshakes. Contains no secrets. */
  onRejected?: (info: {
    reason: StartTlsRejectionReason;
    detail?: string;
  }) => void;
  /**
   * Diagnostics for a socket that errored *after* the handshake completed, e.g.
   * a client that hangs up mid-request. Logging only: the parser-side server
   * owns the teardown of an established connection.
   */
  onEstablishedError?: (info: { code: string }) => void;
}

export interface StartTlsHandle {
  /** Stops watching the plain server, so no new upgrade is accepted. */
  close: () => void;
  /**
   * Releases the upgraded connections this stage opened. Used on shutdown: neither
   * listener can do it afterwards, and the plain listener keeps the underlying TCP
   * socket, so its close would wait out the TLS idle window.
   */
  releaseConnections: () => void;
}

/**
 * Wires the upgrade flow onto a plain listener. Returns a handle whose `close()`
 * removes the listeners and whose `releaseConnections()` lets go of the connections
 * that were already upgraded.
 */
export function attachStartTlsUpgrade(
  options: StartTlsAttachOptions,
): StartTlsHandle {
  const {
    plainServer,
    tlsSideServer,
    getServerOptions,
    handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
    preUpgradeIdleTimeoutMs = DEFAULT_PRE_UPGRADE_IDLE_TIMEOUT_MS,
    onUpgraded,
    onRejected,
    onEstablishedError,
  } = options;

  const reject = (reason: StartTlsRejectionReason, detail?: string): void => {
    onRejected?.({ reason, detail });
  };

  /**
   * Connections this stage hands to the parser side.
   *
   * They are tracked here because no listener can release them later: the
   * parser-side server never calls `listen()`, so its `closeIdleConnections()` does
   * not reach a socket that was passed to it directly, while the plain listener does
   * keep the underlying TCP socket. Closing the plain listener would otherwise wait
   * for the TLS idle window to expire, which is long on purpose.
   */
  const upgradedSockets = new Set<tls.TLSSocket>();

  /**
   * One handler per connection, kept so `onUpgrade` can detach it. Stopping the
   * timer is not enough: `socket.setTimeout(0)` leaves the registered `timeout`
   * listener attached, and the keep-alive timer the parser side arms for an
   * upgraded connection is the same idle timer underneath the TLS wrapper. A
   * listener left behind is reachable from there, and would destroy a connection
   * that is already serving traffic while reporting a finished handshake as a
   * timed-out one.
   */
  const preUpgradeIdleHandlers = new WeakMap<net.Socket, () => void>();

  const onIdleBeforeUpgrade = (socket: net.Socket): void => {
    preUpgradeIdleHandlers.delete(socket);
    reject("handshake-timeout", "idle-before-upgrade");
    socket.destroy();
  };

  const onConnection = (socket: net.Socket): void => {
    // Idle-before-upgrade budget. Disarmed as soon as a request arrives, so an
    // upgraded connection is never affected by this timer or its listener.
    const handler = (): void => {
      onIdleBeforeUpgrade(socket);
    };
    preUpgradeIdleHandlers.set(socket, handler);
    socket.setTimeout(preUpgradeIdleTimeoutMs, handler);
  };

  /** Stops the pre-upgrade idle timer and removes its listener. */
  const disarmPreUpgradeIdleTimer = (socket: net.Socket): void => {
    const handler = preUpgradeIdleHandlers.get(socket);
    if (handler) {
      preUpgradeIdleHandlers.delete(socket);
      socket.removeListener("timeout", handler);
    }
    socket.setTimeout(0);
  };

  const onUpgrade = (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    const connection = asTcpSocket(socket);
    if (connection === null) {
      reject("not-a-tcp-socket");
      socket.destroy();
      return;
    }

    disarmPreUpgradeIdleTimer(connection);

    if (!isTlsUpgradeRequest(req)) {
      reject("not-tls-upgrade");
      connection.write(
        "HTTP/1.1 426 Upgrade Required\r\n" +
          "content-type: application/json\r\n" +
          "content-length: " +
          String(Buffer.byteLength(createUpgradeRequiredBody(), "utf8")) +
          "\r\n" +
          "connection: close\r\n\r\n" +
          createUpgradeRequiredBody(),
      );
      connection.end();
      return;
    }

    connection.write(createSwitchingProtocolsResponse());

    // Bytes already read past the upgrade request must reach the TLS layer, or
    // a client that pipelines its ClientHello would stall. `unshift` puts them
    // back at the head of the readable queue.
    if (head.length > 0 && !requeue(connection, head)) {
      reject("head-not-requeued");
      connection.destroy();
      return;
    }

    const tlsSocket = new tls.TLSSocket(connection, {
      isServer: true,
      ...getServerOptions(),
      minVersion: MIN_TLS_VERSION,
      ALPNProtocols: [STARTTLS_ALPN_PROTOCOL],
    });

    const handshakeTimer = setTimeout(() => {
      reject("handshake-timeout");
      tlsSocket.destroy();
    }, handshakeTimeoutMs);
    handshakeTimer.unref?.();

    upgradedSockets.add(tlsSocket);
    tlsSocket.once("close", () => {
      upgradedSockets.delete(tlsSocket);
    });

    const onHandshakeError = (error: Error): void => {
      clearTimeout(handshakeTimer);
      reject("handshake-failed", nodeErrorCode(error));
      tlsSocket.destroy();
    };
    // Registered before `secure` fires so an error can never go unhandled, and
    // detached on success: past the handshake a socket error is an ordinary
    // disconnect, not a failed upgrade, and destroying here would cut a response
    // that is already on its way out.
    tlsSocket.on("error", onHandshakeError);

    tlsSocket.once("secure", () => {
      clearTimeout(handshakeTimer);
      tlsSocket.removeListener("error", onHandshakeError);
      // Errors are still surfaced, but only as diagnostics: from here the
      // parser-side server owns the connection and its teardown.
      tlsSocket.on("error", (error: Error) => {
        onEstablishedError?.({ code: nodeErrorCode(error) });
      });
      onUpgraded?.({
        protocol: tlsSocket.getProtocol(),
        alpn:
          typeof tlsSocket.alpnProtocol === "string"
            ? tlsSocket.alpnProtocol
            : null,
      });
      // `TLSSocket.encrypted` is already true, so `req.socket.encrypted` lets
      // the application tell upgraded connections from plaintext ones.
      tlsSideServer.emit("connection", tlsSocket);
    });
  };

  plainServer.on("connection", onConnection);
  plainServer.on("upgrade", onUpgrade);

  return {
    close() {
      plainServer.removeListener("connection", onConnection);
      plainServer.removeListener("upgrade", onUpgrade);
    },
    releaseConnections() {
      // A connection that is still open has nowhere to go once both listeners are
      // closed: releasing it here is what lets the process finish instead of idling
      // out the TLS keep-alive window.
      for (const socket of upgradedSockets) {
        socket.destroy();
      }
      upgradedSockets.clear();
    },
  };
}

/** Narrows the socket type handed to the `upgrade` event. */
function asTcpSocket(socket: Duplex): net.Socket | null {
  return socket instanceof net.Socket ? socket : null;
}

/**
 * Puts already-read bytes back at the head of the socket's readable queue.
 * Node's own types declare `unshift` as returning void, so the method is read
 * through a narrow local shape rather than assumed to exist.
 */
function requeue(connection: net.Socket, head: Buffer): boolean {
  const unshift = (
    connection as unknown as { unshift?: (chunk: Buffer) => boolean }
  ).unshift;
  if (typeof unshift !== "function") {
    return false;
  }
  unshift.call(connection, head);
  return true;
}
