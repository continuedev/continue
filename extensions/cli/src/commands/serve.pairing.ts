// File name: serve.pairing.ts
// © 2026 Schwarzemona All rights reserved.
import crypto from "crypto";
import type { RequestHandler } from "express";
import tls from "tls";

import {
  createFailureTracker,
  extractBearerToken,
  TOO_MANY_REQUESTS_ERROR,
  UNAUTHORIZED_ERROR,
  type ServeRateLimit,
} from "./serve.auth.js";

/**
 * One-time pairing codes for `cn serve`.
 *
 * The point is to hand a short-lived, single-use credential to a remote client
 * without pasting a long-lived API key into a chat. The code is generated at
 * startup, printed to the local console only, and consumed on first success.
 *
 * Neither the code nor the issued session token is ever stored in plain form or
 * written to the log: only keyed digests are kept, and diagnostics receive
 * timestamps and source addresses exclusively.
 */

/** Environment variable enabling pairing (`--pairing` wins over this). */
export const PAIRING_ENV_VAR = "CONTINUE_SERVE_PAIRING";

/** Environment variable overriding the code lifetime, in seconds. */
export const PAIRING_TTL_ENV_VAR = "CONTINUE_SERVE_PAIRING_TTL_SECONDS";

/** Code lifetime when nothing is configured: short on purpose. */
export const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;

/**
 * Upper bound for the code lifetime. A long-lived one-time code is just a
 * worse API key, so the value is clamped instead of trusted.
 */
export const MAX_PAIRING_TTL_MS = 15 * 60 * 1000;

/** Shortest accepted code lifetime; anything smaller is almost unusable. */
export const MIN_PAIRING_TTL_MS = 10 * 1000;

/** Characters in the raw code (displayed as `XXXX-XXXX`). */
export const PAIRING_CODE_LENGTH = 8;

/** Guesses allowed for one code before it is burned. */
export const MAX_CODE_ATTEMPTS = 5;

/** Bytes of entropy in the issued session token (base64url encoded). */
export const SESSION_TOKEN_BYTES = 32;

/**
 * A session never outlives the process, and this caps how long a process can
 * keep one alive.
 */
export const DEFAULT_SESSION_MAX_LIFETIME_MS = 12 * 60 * 60 * 1000;

/** Machine-readable error codes for the pairing routes. */
export const PAIRING_FAILED_ERROR = "pairing_failed";
export const PAIRING_UNAVAILABLE_ERROR = "pairing_unavailable";
export const TLS_REQUIRED_ERROR = "tls_required";

/**
 * `I`, `O`, `0` and `1` are excluded because they get mistyped when a human
 * retypes the code from a chat window.
 */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Global guess budget across all sources, inside the rate-limit window. */
export const GLOBAL_PAIRING_RATE_LIMIT: ServeRateLimit = {
  windowMs: 60_000,
  maxFailures: 20,
};

/** Per-source guess budget, independent of the per-code counter. */
export const SOURCE_PAIRING_RATE_LIMIT: ServeRateLimit = {
  windowMs: 60_000,
  maxFailures: 10,
};

/** Parsed result of one `POST /pair` attempt. Never contains the code. */
export interface PairingAttemptResult {
  status: "paired" | "invalid" | "unavailable" | "rate-limited";
  /** Why an attempt was not usable; safe to log. */
  reason?:
    | "not-issued"
    | "expired"
    | "exhausted"
    | "consumed"
    | "malformed"
    | "rate-limited";
  /** Present only when `status === "paired"`. Handle as a secret. */
  token?: string;
  /** ISO 8601 expiry of the issued session, present only on success. */
  expiresAt?: string;
}

/** Non-secret view of the active pairing session. */
export interface PairingSessionInfo {
  /** ISO 8601 expiry of the session token. */
  expiresAt: string;
}

/** Result of issuing a code, meant for the local console. */
export interface PairingIssueResult {
  /** Grouped for reading aloud, e.g. `QK7M-3TB2`. */
  displayCode: string;
  /** ISO 8601 expiry of the code. */
  expiresAt: string;
}

export interface PairingRegistry {
  /** Issues the one-time code. Call once at startup; replaces any old code. */
  issue: () => PairingIssueResult;
  /** Whether a code exists that has not been consumed, burned or expired. */
  hasUsableCode: () => boolean;
  /** Validates one code guess. `source` is an address, never a secret. */
  attempt: (rawCode: string, source: string) => PairingAttemptResult;
  /** True when `token` matches the active, unexpired session. */
  verifySessionToken: (token: string) => boolean;
  /** Revokes the session owned by `token`. Returns false when it does not match. */
  unpair: (token: string) => boolean;
  /** The active session, or null when there is none. */
  activeSession: () => PairingSessionInfo | null;
  /** Revokes the session and burns the code (used on shutdown). */
  revokeAll: () => void;
}

export interface PairingRegistryOptions {
  /** Code lifetime in milliseconds, clamped into [MIN_PAIRING_TTL_MS, MAX_PAIRING_TTL_MS]. */
  ttlMs?: number;
  /** Guesses per code before it is burned. */
  maxAttempts?: number;
  /** Ceiling for a session token's lifetime. */
  sessionMaxLifetimeMs?: number;
  /** Per-source guess budget, or null to disable. */
  sourceRateLimit?: ServeRateLimit | null;
  /** Global guess budget, or null to disable. */
  globalRateLimit?: ServeRateLimit | null;
  /** Test seam for the clock. */
  now?: () => number;
}

/** Reads `--pairing` / `CONTINUE_SERVE_PAIRING`. The flag wins. */
export function readPairingFlag(
  flags: { pairing?: boolean },
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (flags.pairing === true) {
    return true;
  }

  const raw = env[PAIRING_ENV_VAR];
  if (typeof raw !== "string") {
    return false;
  }
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

/**
 * Resolves the code lifetime. The environment value is in seconds and is
 * clamped, because an unbounded lifetime defeats the one-time design.
 */
export function resolvePairingTtlMs(
  env: Record<string, string | undefined> = process.env,
): { ttlMs: number; clampedFrom: number | null } {
  const raw = env[PAIRING_TTL_ENV_VAR];
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ttlMs: DEFAULT_PAIRING_TTL_MS, clampedFrom: null };
  }

  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { ttlMs: DEFAULT_PAIRING_TTL_MS, clampedFrom: null };
  }

  const requested = Math.round(seconds * 1000);
  const ttlMs = Math.min(
    Math.max(requested, MIN_PAIRING_TTL_MS),
    MAX_PAIRING_TTL_MS,
  );
  return { ttlMs, clampedFrom: requested === ttlMs ? null : requested };
}

/** Cryptographically random code over the unambiguous alphabet. */
export function generatePairingCode(): string {
  const bytes = crypto.randomBytes(PAIRING_CODE_LENGTH);
  let code = "";
  for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
    // Rejection-free: 32 characters divide 256 evenly, so no modulo bias.
    code += CODE_ALPHABET[(bytes[index] ?? 0) % CODE_ALPHABET.length];
  }
  return code;
}

/** Groups a code for humans: `QK7M3TB2` -> `QK7M-3TB2`. */
export function formatPairingCode(code: string): string {
  const half = Math.ceil(code.length / 2);
  return `${code.slice(0, half)}-${code.slice(half)}`;
}

/** Uppercases a code and ignores separators, so `qk7m 3tb2` still works. */
export function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Creates the in-memory pairing state. Only HMAC digests are retained: the key
 * is random per process, so a memory dump or a debug log cannot be replayed
 * against another process, and the attempt budget bounds online guessing.
 */
export function createPairingRegistry(
  options: PairingRegistryOptions = {},
): PairingRegistry {
  const ttlMs = clampTtl(options.ttlMs ?? DEFAULT_PAIRING_TTL_MS);
  const maxAttempts = Math.max(1, options.maxAttempts ?? MAX_CODE_ATTEMPTS);
  const sessionMaxLifetimeMs =
    options.sessionMaxLifetimeMs ?? DEFAULT_SESSION_MAX_LIFETIME_MS;
  const now = options.now ?? (() => Date.now());

  const hmacKey = crypto.randomBytes(32);
  const digest = (value: string): Buffer =>
    crypto.createHmac("sha256", hmacKey).update(value, "utf8").digest();

  let codeDigest: Buffer | null = null;
  let codeExpiresAt = 0;
  let codeAttempts = 0;
  /** True once the code has been traded for a session token. */
  let codeConsumed = false;

  let sessionDigest: Buffer | null = null;
  let sessionExpiresAt = 0;

  const sourceTracker =
    options.sourceRateLimit === null
      ? null
      : createFailureTracker(
          options.sourceRateLimit ?? SOURCE_PAIRING_RATE_LIMIT,
        );
  const globalTracker =
    options.globalRateLimit === null
      ? null
      : createFailureTracker(
          options.globalRateLimit ?? GLOBAL_PAIRING_RATE_LIMIT,
        );

  const clearCode = (): void => {
    codeDigest = null;
    codeExpiresAt = 0;
    codeAttempts = 0;
    codeConsumed = false;
  };

  const clearSession = (): void => {
    sessionDigest = null;
    sessionExpiresAt = 0;
  };

  /** Burns the code once the guess budget is spent; a later correct guess fails too. */
  const burnIfExhausted = (): void => {
    if (codeAttempts < maxAttempts) {
      return;
    }
    clearCode();
  };

  const verifyToken = (token: string): boolean => {
    const stored = sessionDigest;
    if (stored === null) {
      return false;
    }
    if (now() >= sessionExpiresAt) {
      clearSession();
      return false;
    }
    return crypto.timingSafeEqual(digest(token), stored);
  };

  return {
    issue() {
      const code = generatePairingCode();
      codeDigest = digest(code);
      codeExpiresAt = now() + ttlMs;
      codeAttempts = 0;
      codeConsumed = false;
      return {
        displayCode: formatPairingCode(code),
        expiresAt: new Date(codeExpiresAt).toISOString(),
      };
    },

    hasUsableCode() {
      return codeDigest !== null && !codeConsumed && now() < codeExpiresAt;
    },

    attempt(rawCode, source) {
      // Rate limits are checked before anything is compared, so a flooded
      // client cannot even probe the code counter.
      if (globalTracker) {
        if (globalTracker.isBlocked("*")) {
          return { status: "rate-limited", reason: "rate-limited" };
        }
      }
      if (sourceTracker) {
        if (sourceTracker.isBlocked(source)) {
          return { status: "rate-limited", reason: "rate-limited" };
        }
      }

      const recordFailure = (): void => {
        globalTracker?.recordFailure("*");
        sourceTracker?.recordFailure(source);
      };

      const stored = codeDigest;
      if (stored === null) {
        // Counted as well: probing whether a code exists is itself noise.
        recordFailure();
        return { status: "unavailable", reason: "not-issued" };
      }
      if (now() >= codeExpiresAt) {
        clearCode();
        recordFailure();
        return { status: "unavailable", reason: "expired" };
      }

      const candidate = normalizePairingCode(rawCode);

      if (codeConsumed) {
        // Already used. Answered exactly like a wrong guess, so the response can
        // never confirm that a captured code really was the live one. The guess
        // counter keeps running, so a consumed code is destroyed after the same
        // budget rather than probed forever.
        codeAttempts += 1;
        recordFailure();
        burnIfExhausted();
        return { status: "invalid" };
      }

      if (candidate.length !== PAIRING_CODE_LENGTH) {
        codeAttempts += 1;
        recordFailure();
        burnIfExhausted();
        return { status: "invalid", reason: "malformed" };
      }

      const candidateDigest = digest(candidate);
      if (!crypto.timingSafeEqual(candidateDigest, stored)) {
        codeAttempts += 1;
        recordFailure();
        burnIfExhausted();
        return { status: "invalid" };
      }

      // Success burns the code: it can never be replayed. The digest stays so a
      // replay attempt keeps looking like an ordinary wrong guess.
      codeConsumed = true;

      const token = crypto
        .randomBytes(SESSION_TOKEN_BYTES)
        .toString("base64url");
      // A new pairing replaces the previous session; only one at a time.
      sessionDigest = digest(token);
      sessionExpiresAt = now() + sessionMaxLifetimeMs;

      return {
        status: "paired",
        token,
        expiresAt: new Date(sessionExpiresAt).toISOString(),
      };
    },

    verifySessionToken(token) {
      return verifyToken(token);
    },

    unpair(token) {
      if (!verifyToken(token)) {
        return false;
      }
      clearSession();
      return true;
    },

    activeSession() {
      if (sessionDigest === null) {
        return null;
      }
      if (now() >= sessionExpiresAt) {
        clearSession();
        return null;
      }
      return { expiresAt: new Date(sessionExpiresAt).toISOString() };
    },

    revokeAll() {
      clearCode();
      clearSession();
    },
  };
}

/** Clamps a lifetime into the supported band. */
function clampTtl(value: number): number {
  return Math.min(Math.max(value, MIN_PAIRING_TTL_MS), MAX_PAIRING_TTL_MS);
}

/**
 * Rejects routes reached over a plaintext channel. Pairing codes and session
 * tokens are only ever accepted after TLS has been established, whether that is
 * direct HTTPS or a completed STARTTLS upgrade.
 */
export function createTlsChannelGuard(
  onRejected?: (info: { method: string; path: string }) => void,
): RequestHandler {
  return (req, res, next) => {
    // A `tls.TLSSocket` is what both `https.Server` and a completed STARTTLS
    // upgrade deliver; a plain `net.Socket` means the request is unprotected.
    if (req.socket instanceof tls.TLSSocket) {
      next();
      return;
    }

    onRejected?.({ method: req.method, path: req.path });
    res.status(403).json({ error: TLS_REQUIRED_ERROR });
  };
}

export interface PairHandlerOptions {
  registry: PairingRegistry;
  /** Diagnostics sink: timestamp and address only, never a code or token. */
  onPairAttempt?: (info: {
    ok: boolean;
    source: string;
    reason?: string;
  }) => void;
}

/**
 * `POST /pair` with body `{ "code": "XXXX-XXXX" }`.
 *
 * Failures are intentionally uniform: the response never reveals whether the
 * code was wrong, expired, burned or already used, and never a remaining count.
 */
export function createPairHandler(options: PairHandlerOptions): RequestHandler {
  const { registry, onPairAttempt } = options;

  return (req, res) => {
    const source = req.ip ?? "unknown-address";
    const body = req.body as { code?: unknown } | undefined;
    const code = typeof body?.code === "string" ? body.code : "";

    if (code.trim().length === 0) {
      onPairAttempt?.({ ok: false, source, reason: "malformed" });
      res.status(401).json({ error: PAIRING_FAILED_ERROR });
      return;
    }

    const result = registry.attempt(code, source);
    onPairAttempt?.({
      ok: result.status === "paired",
      source,
      reason:
        result.reason ??
        (result.status === "invalid" ? "invalid" : result.status),
    });

    if (result.status === "paired" && result.token && result.expiresAt) {
      res
        .status(200)
        .json({ token: result.token, expiresAt: result.expiresAt });
      return;
    }

    if (result.status === "rate-limited") {
      res.status(429).json({ error: TOO_MANY_REQUESTS_ERROR });
      return;
    }

    if (result.status === "unavailable") {
      res.status(410).json({ error: PAIRING_UNAVAILABLE_ERROR });
      return;
    }

    res.status(401).json({ error: PAIRING_FAILED_ERROR });
  };
}

/**
 * Log line for one pairing attempt. Only ever built from non-secret fields, so
 * the code and the issued token cannot leak into the retained log file.
 */
export function pairAttemptLogLine(info: {
  ok: boolean;
  source: string;
  reason?: string;
}): string {
  return `Pairing attempt ${info.ok ? "succeeded" : "rejected"} from ${info.source}${
    info.reason ? ` (${info.reason})` : ""
  }`;
}

/**
 * Stand-in for the pairing routes when pairing is not enabled. Answers as if no
 * code were currently accepted, so the routes exist and never leak whether the
 * feature is compiled in.
 */
export function createPairingDisabledHandler(): RequestHandler {
  return (_req, res) => {
    res.status(410).json({ error: PAIRING_UNAVAILABLE_ERROR });
  };
}

/**
 * `POST /unpair` revokes the session that owns the presented bearer token.
 * It sits behind the bearer gate, so an unknown token never reaches it.
 */
export function createUnpairHandler(registry: PairingRegistry): RequestHandler {
  return (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (token === null || !registry.unpair(token)) {
      res.status(401).json({ error: UNAUTHORIZED_ERROR });
      return;
    }

    res.status(200).json({ ok: true, unpaired: true });
  };
}
