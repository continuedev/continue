// File name: serve.tls.ts
// © 2026 Schwarzemona All rights reserved.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  createSecureContext,
  type SecureContextOptions,
  type SecureVersion,
} from "tls";

import { t } from "../i18n.js";
import { ServeConfigurationError } from "./serve.auth.js";

/**
 * TLS material for the `cn serve` HTTPS server: certificate/private-key
 * resolution, PEM validation and hot reload of rotated certificates.
 *
 * Like `serve.auth.ts`, this module stays free of `core` and service-container
 * imports so the security-relevant logic is unit testable on its own. Only
 * Node.js built-ins are used; no ACME client and no extra dependencies.
 */

/** Environment variable carrying the certificate chain path. */
export const TLS_CERT_ENV_VAR = "CONTINUE_SERVE_TLS_CERT";

/** Environment variable carrying the private key path. */
export const TLS_KEY_ENV_VAR = "CONTINUE_SERVE_TLS_KEY";

/** Floor for negotiated TLS versions. Older versions are refused outright. */
export const MIN_TLS_VERSION: SecureVersion = "TLSv1.2";

/**
 * Certificate writers (certbot, step, `cp` of a renewed bundle) usually emit
 * several filesystem events per update, so reloads are coalesced.
 */
export const DEFAULT_CERT_RELOAD_DEBOUNCE_MS = 500;

export interface ServeTlsFlags {
  /** Raw `--tls-cert` value, if provided. */
  tlsCert?: string;
  /** Raw `--tls-key` value, if provided. */
  tlsKey?: string;
}

export interface ServeTlsPaths {
  /** Certificate chain PEM file (leaf first). */
  certPath: string;
  /** Private key PEM file. */
  keyPath: string;
}

export interface ServeCertificateSummary {
  /** Subject of the leaf certificate actually served. */
  subject: string;
  /** Issuer of the leaf certificate actually served. */
  issuer: string;
  /** Human readable expiry of the leaf certificate. */
  expiresAt: string;
  /** SHA-256 fingerprint, safe to log and useful for spotting a rotation. */
  fingerprint256: string;
  /** True when the leaf certificate is already past its validity end. */
  isExpired: boolean;
}

export interface ServeTlsMaterial extends ServeTlsPaths {
  /** Options handed to `https.createServer` / `server.setSecureContext`. */
  serverOptions: SecureContextOptions;
  /** Operator-facing description of the leaf certificate (no key material). */
  certificateSummary: ServeCertificateSummary;
  /** Re-reads the files from disk and returns fresh options (used on reload). */
  readServerOptions: () => SecureContextOptions;
}

/** Trims a value and maps blank strings to undefined, matching the API-key rule. */
function readConfiguredPath(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Resolves which certificate/key files to use. Command line flags win over the
 * environment variables, and a half-configured pair is refused rather than
 * silently downgraded to plain HTTP.
 */
export function resolveServeTlsPaths(
  flags: ServeTlsFlags,
  env: Record<string, string | undefined> = process.env,
): ServeTlsPaths | null {
  const certPath =
    readConfiguredPath(flags.tlsCert) ??
    readConfiguredPath(env[TLS_CERT_ENV_VAR]);
  const keyPath =
    readConfiguredPath(flags.tlsKey) ??
    readConfiguredPath(env[TLS_KEY_ENV_VAR]);

  if (!certPath && !keyPath) {
    return null;
  }

  if (!certPath) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: a TLS private key was given but no certificate. ` +
          `Pass --tls-cert <path> (or set ${TLS_CERT_ENV_VAR}) next to --tls-key/${TLS_KEY_ENV_VAR}. ` +
          `The server does not fall back to plain HTTP.`,
        `起動を拒否します: TLS 秘密鍵が指定されましたが証明書がありません。` +
          `--tls-key/${TLS_KEY_ENV_VAR} に続けて --tls-cert <path> (または ${TLS_CERT_ENV_VAR}) を指定してください。` +
          `サーバーが平文 HTTP へ降格することはありません。`,
      ),
    );
  }

  if (!keyPath) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: a TLS certificate was given but no private key. ` +
          `Pass --tls-key <path> (or set ${TLS_KEY_ENV_VAR}) next to --tls-cert/${TLS_CERT_ENV_VAR}. ` +
          `The server does not fall back to plain HTTP.`,
        `起動を拒否します: TLS 証明書が指定されましたが秘密鍵がありません。` +
          `--tls-cert/${TLS_CERT_ENV_VAR} に続けて --tls-key <path> (または ${TLS_KEY_ENV_VAR}) を指定してください。` +
          `サーバーが平文 HTTP へ降格することはありません。`,
      ),
    );
  }

  return { certPath, keyPath };
}

/** Reads a TLS file, describing the failure without echoing file contents. */
function readTlsFile(
  filePath: string,
  label: "certificate" | "private key",
): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    const code = getNodeErrorCode(error);
    const reason =
      code === "ENOENT"
        ? t("the file does not exist", "ファイルが存在しません")
        : t(
            `the file could not be read (${code ?? "unknown error"})`,
            `ファイルを読み取れません (${code ?? "不明なエラー"})`,
          );
    throw new ServeConfigurationError(
      t(
        `Refusing to start: the TLS ${label} at "${filePath}" is unusable because ${reason}. ` +
          `The server does not fall back to plain HTTP.`,
        `起動を拒否します: TLS の ${label === "certificate" ? "証明書" : "秘密鍵"} "${filePath}" は${reason}ため使用できません。` +
          `サーバーが平文 HTTP へ降格することはありません。`,
      ),
    );
  }
}

/** Node/OpenSSL error codes only; error messages are never surfaced for key files. */
function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** Extracts the PEM blocks of a given label from a file body. */
function extractPemBlocks(fileBody: string, label: string): string[] {
  const pattern = new RegExp(
    `-----BEGIN ${label}-----[\\s\\S]*?-----END ${label}-----`,
    "g",
  );
  return fileBody.match(pattern) ?? [];
}

/**
 * Parses the certificate chain. The first block is the leaf served to clients,
 * which is also the convention expected by Node's TLS stack.
 */
function parseCertificateChain(fileBody: string): crypto.X509Certificate[] {
  const blocks = extractPemBlocks(fileBody, "CERTIFICATE");

  if (blocks.length === 0) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: the TLS certificate file holds no PEM certificate ` +
          `(expected a "-----BEGIN CERTIFICATE-----" block).`,
        `起動を拒否します: TLS 証明書ファイルに PEM 証明書が含まれていません` +
          `(「-----BEGIN CERTIFICATE-----」ブロックが必要です)。`,
      ),
    );
  }

  return blocks.map((block) => {
    try {
      return new crypto.X509Certificate(block);
    } catch {
      throw new ServeConfigurationError(
        t(
          `Refusing to start: the TLS certificate file holds a PEM block that is not a valid X.509 certificate.`,
          `起動を拒否します: TLS 証明書ファイル内の PEM ブロックが有効な X.509 証明書ではありません。`,
        ),
      );
    }
  });
}

/** Parses the private key. Passphrase-protected keys are not supported. */
function parsePrivateKey(fileBody: string): crypto.KeyObject {
  if (!/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/.test(fileBody)) {
    throw new ServeConfigurationError(
      t(
        `Refusing to start: the TLS private key file holds no PEM private key ` +
          `(expected a "-----BEGIN PRIVATE KEY-----" block).`,
        `起動を拒否します: TLS 秘密鍵ファイルに PEM 秘密鍵が含まれていません` +
          `(「-----BEGIN PRIVATE KEY-----」ブロックが必要です)。`,
      ),
    );
  }

  try {
    return crypto.createPrivateKey(fileBody);
  } catch (error) {
    const code = getNodeErrorCode(error);
    throw new ServeConfigurationError(
      t(
        `Refusing to start: the TLS private key could not be parsed (${code ?? "parse error"}). ` +
          `Unencrypted PKCS#8/PKCS#1 PEM keys are supported; passphrase-protected keys are not. ` +
          `The key contents are never logged.`,
        `起動を拒否します: TLS 秘密鍵を解析できませんでした (${code ?? "解析エラー"})。` +
          `未暗号化の PKCS#8/PKCS#1 PEM 鍵に対応し、パスフレーズ保護された鍵には対応しません。` +
          `鍵の内容はログへ出力されません。`,
      ),
    );
  }
}

/** DER of the SubjectPublicKeyInfo, identical for a key and its own certificate. */
function publicKeySpki(key: crypto.KeyObject): Buffer {
  const publicKey = key.type === "public" ? key : crypto.createPublicKey(key);
  return publicKey.export({ type: "spki", format: "der" });
}

/**
 * Detects a certificate/key mismatch before binding a socket. Node would only
 * fail during the handshake, which is a much worse place to discover it.
 */
function assertKeyMatchesCertificate(
  leaf: crypto.X509Certificate,
  privateKey: crypto.KeyObject,
  paths: ServeTlsPaths,
): void {
  if (publicKeySpki(privateKey).equals(publicKeySpki(leaf.publicKey))) {
    return;
  }

  throw new ServeConfigurationError(
    t(
      `Refusing to start: the private key "${paths.keyPath}" does not match the certificate ` +
        `"${paths.certPath}". Serve the key that was used to create this certificate request. ` +
        `The server does not fall back to plain HTTP.`,
      `起動を拒否します: 秘密鍵 "${paths.keyPath}" が証明書 "${paths.certPath}" と一致しません。` +
        `この証明書の作成に使われた鍵を指定してください。` +
        `サーバーが平文 HTTP へ降格することはありません。`,
    ),
  );
}

function describeLeaf(leaf: crypto.X509Certificate): ServeCertificateSummary {
  const expiresAt = new Date(leaf.validTo);
  return {
    subject: leaf.subject.replace(/\s+/g, ", "),
    issuer: leaf.issuer.replace(/\s+/g, ", "),
    expiresAt: leaf.validTo,
    fingerprint256: leaf.fingerprint256,
    isExpired: Number.isFinite(expiresAt.getTime())
      ? expiresAt.getTime() < Date.now()
      : true,
  };
}

/** Builds the TLS options from validated PEM bodies. */
function buildSecureContextOptions(
  keyPem: string,
  certPem: string,
): SecureContextOptions {
  return { key: keyPem, cert: certPem, minVersion: MIN_TLS_VERSION };
}

/**
 * Reads, validates and builds the TLS options. `tls.createSecureContext` is built
 * once and discarded so OpenSSL itself confirms the pair: a context that OpenSSL
 * would reject never reaches a listening socket.
 */
function readValidatedServerOptions(paths: ServeTlsPaths): {
  options: SecureContextOptions;
  leaf: crypto.X509Certificate;
} {
  const certPem = readTlsFile(paths.certPath, "certificate");
  const keyPem = readTlsFile(paths.keyPath, "private key");

  const chain = parseCertificateChain(certPem);
  const privateKey = parsePrivateKey(keyPem);
  assertKeyMatchesCertificate(chain[0], privateKey, paths);

  const options = buildSecureContextOptions(keyPem, certPem);
  createSecureContext(options);

  return { options, leaf: chain[0] };
}

/**
 * Loads and validates the certificate/key pair. Every failure is a
 * `ServeConfigurationError` so the caller can refuse to start instead of
 * serving plain HTTP or a broken TLS context.
 */
export function loadServeTlsMaterial(paths: ServeTlsPaths): ServeTlsMaterial {
  const { options, leaf } = readValidatedServerOptions(paths);

  return {
    ...paths,
    serverOptions: options,
    certificateSummary: describeLeaf(leaf),
    readServerOptions: () => readValidatedServerOptions(paths).options,
  };
}

export interface CertificateReloadOptions {
  /** Files to watch and re-read. */
  paths: ServeTlsPaths;
  /** Applies freshly validated options or context to the live TLS server. */
  applyOptions: (options: SecureContextOptions) => void;
  /** Called after a successful swap; carries no key material. */
  onReloaded?: (summary: ServeCertificateSummary) => void;
  /** Called when a reload attempt failed; the previous context stays live. */
  onReloadError?: (message: string) => void;
  /** Coalescing window for the burst of events a file write produces. */
  debounceMs?: number;
}

export interface CertificateReloadHandle {
  /** Stops watching. Safe to call more than once. */
  close: () => void;
  /** Runs one reload immediately (the debounced path calls this too). */
  reloadNow: () => boolean;
}

/**
 * Watches the certificate and key files and swaps the server's secure context
 * when they change, so a renewed certificate needs no restart.
 *
 * The parent directories are watched rather than the files themselves: renewal
 * tools replace files by rename, which detaches a per-file watcher on POSIX and
 * is reported as a rename on Windows. Failures are reported and ignored, the
 * previously loaded certificate keeps serving.
 */
export function startCertificateReloadWatcher(
  options: CertificateReloadOptions,
): CertificateReloadHandle {
  const {
    paths,
    applyOptions,
    onReloaded,
    onReloadError,
    debounceMs = DEFAULT_CERT_RELOAD_DEBOUNCE_MS,
  } = options;

  const watchedFiles = new Map<string, string[]>();
  for (const filePath of [paths.certPath, paths.keyPath]) {
    const resolved = path.resolve(filePath);
    const directory = path.dirname(resolved);
    const existing = watchedFiles.get(directory) ?? [];
    existing.push(path.basename(resolved).toLowerCase());
    watchedFiles.set(directory, existing);
  }

  let timer: NodeJS.Timeout | null = null;
  const watchers: fs.FSWatcher[] = [];

  const reloadNow = (): boolean => {
    try {
      const material = loadServeTlsMaterial(paths);
      applyOptions(material.serverOptions);
      onReloaded?.(material.certificateSummary);
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "unknown configuration error";
      onReloadError?.(message);
      return false;
    }
  };

  const scheduleReload = (): void => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      reloadNow();
    }, debounceMs);
  };

  const matchesWatchedFile = (directory: string, filename: string): boolean => {
    const names = watchedFiles.get(directory) ?? [];
    const lowered = filename.toLowerCase();
    return names.some((name) => name === lowered);
  };

  for (const directory of watchedFiles.keys()) {
    try {
      const watcher = fs.watch(
        directory,
        { persistent: false },
        (_event, filename) => {
          if (filename && !matchesWatchedFile(directory, filename)) {
            return;
          }
          scheduleReload();
        },
      );
      watcher.on("error", (error) => {
        onReloadError?.(
          `the certificate watcher for "${directory}" stopped (${getNodeErrorCode(error) ?? "error"})`,
        );
      });
      watchers.push(watcher);
    } catch (error) {
      onReloadError?.(
        `the certificate watcher for "${directory}" could not start (${getNodeErrorCode(error) ?? "error"})`,
      );
    }
  }

  return {
    close: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          // Already closed; nothing to do.
        }
      }
      watchers.length = 0;
    },
    reloadNow,
  };
}
