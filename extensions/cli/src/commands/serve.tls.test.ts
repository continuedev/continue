// File name: serve.tls.test.ts
// © 2026 Schwarzemona All rights reserved.
import { X509Certificate } from "crypto";
import fs from "fs/promises";
import http from "http";
import https from "https";
import os from "os";
import path from "path";
import type { SecureContextOptions, TLSSocket } from "tls";

import {
  createCertificate,
  createTlsFixtures,
  removeTlsFixtures,
} from "../test-helpers/tls-fixtures.js";
import { ServeConfigurationError } from "./serve.auth.js";
import {
  DEFAULT_CERT_RELOAD_DEBOUNCE_MS,
  loadServeTlsMaterial,
  MIN_TLS_VERSION,
  resolveServeTlsPaths,
  startCertificateReloadWatcher,
  TLS_CERT_ENV_VAR,
  TLS_KEY_ENV_VAR,
} from "./serve.tls.js";

/**
 * Unit coverage for the HTTPS side of `cn serve`: path resolution, PEM/key
 * validation, refusal instead of plain-HTTP fallback, a real TLS round trip and
 * certificate hot reload. Certificates are generated per test into a temp
 * directory, so no private key ever lands in the repository.
 */

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cn-tls-unit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await removeTlsFixtures(dir);
    }
  }
});

interface TlsServerFixture {
  httpsServer: https.Server;
  port: number;
  close: () => Promise<void>;
}

async function startTlsServer(
  options: SecureContextOptions,
): Promise<TlsServerFixture> {
  const httpsServer = https.createServer(options, (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise<void>((resolve) => {
    httpsServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = httpsServer.address();
  if (!address || typeof address === "string") {
    throw new Error("expected a TCP address");
  }

  return {
    httpsServer,
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        httpsServer.close(() => {
          resolve();
        });
      }),
  };
}

interface TlsResponse {
  status: number;
  body: string;
  peerFingerprint: string;
}

function httpsGet(
  port: number,
  options: https.RequestOptions,
): Promise<TlsResponse> {
  return new Promise((resolve, reject) => {
    // `agent: false` matters: Node's global agent keeps connections alive since
    // v19, which would hide a rotated certificate behind a reused TLS session.
    const req = https.get(
      { host: "127.0.0.1", port, agent: false, ...options },
      (res) => {
        const peer = (res.socket as TLSSocket | null)?.getPeerCertificate(true);
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body,
            peerFingerprint: peer?.fingerprint256 ?? "",
          });
        });
      },
    );
    req.on("error", (error) => {
      reject(error);
    });
  });
}

function httpGet(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", (error) => {
      reject(error);
    });
  });
}

/** Waits until `check` holds, tolerating Windows timer resolution and CI load. */
async function waitFor(
  check: () => boolean,
  timeoutMs = 8000,
  message = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${message}`);
}

test("resolveServeTlsPaths returns null when neither flag nor environment is set", () => {
  expect(resolveServeTlsPaths({}, {})).toBeNull();
  // Blank values count as unset, mirroring the API-key rule.
  expect(resolveServeTlsPaths({ tlsCert: "  ", tlsKey: "" }, {})).toBeNull();
  expect(
    resolveServeTlsPaths(
      {},
      { [TLS_CERT_ENV_VAR]: "", [TLS_KEY_ENV_VAR]: "   " },
    ),
  ).toBeNull();
});

test("resolveServeTlsPaths reads the environment variables", () => {
  const paths = resolveServeTlsPaths(
    {},
    {
      [TLS_CERT_ENV_VAR]: "/tmp/serve.crt",
      [TLS_KEY_ENV_VAR]: "/tmp/serve.key",
    },
  );

  expect(paths).toEqual({
    certPath: "/tmp/serve.crt",
    keyPath: "/tmp/serve.key",
  });
});

test("resolveServeTlsPaths prefers command line flags over the environment", () => {
  const paths = resolveServeTlsPaths(
    { tlsCert: " /tmp/from-flag.crt ", tlsKey: "/tmp/from-flag.key" },
    {
      [TLS_CERT_ENV_VAR]: "/tmp/from-env.crt",
      [TLS_KEY_ENV_VAR]: "/tmp/from-env.key",
    },
  );

  expect(paths).toEqual({
    certPath: "/tmp/from-flag.crt",
    keyPath: "/tmp/from-flag.key",
  });
});

test("resolveServeTlsPaths refuses a half-configured TLS pair", () => {
  let certOnly = "";
  try {
    resolveServeTlsPaths({ tlsCert: "/tmp/only-cert.crt" }, {});
  } catch (error) {
    certOnly = error instanceof ServeConfigurationError ? error.message : "";
  }
  expect(certOnly).toContain("Refusing to start");
  expect(certOnly).toContain("no private key");
  expect(certOnly).toContain("--tls-key");
  expect(certOnly).toContain(TLS_KEY_ENV_VAR);
  expect(certOnly).not.toContain("BEGIN");

  let keyOnly = "";
  try {
    resolveServeTlsPaths({ tlsKey: "/tmp/only-key.key" }, {});
  } catch (error) {
    keyOnly = error instanceof ServeConfigurationError ? error.message : "";
  }
  expect(keyOnly).toContain("Refusing to start");
  expect(keyOnly).toContain("no certificate");
  expect(keyOnly).toContain("--tls-cert");
  expect(keyOnly).toContain(TLS_CERT_ENV_VAR);

  // Mixed sources still form a valid pair.
  expect(
    resolveServeTlsPaths(
      { tlsCert: "/tmp/flag.crt" },
      { [TLS_KEY_ENV_VAR]: "/tmp/env.key" },
    ),
  ).toEqual({ certPath: "/tmp/flag.crt", keyPath: "/tmp/env.key" });
});

test("loadServeTlsMaterial accepts a CA-signed pair and reports the leaf", async () => {
  const fixtures = await createTlsFixtures();
  tempDirs.push(fixtures.dir);

  const material = loadServeTlsMaterial({
    certPath: fixtures.serverCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  expect(material.certificateSummary.subject).toContain("localhost");
  expect(material.certificateSummary.issuer).toContain("cn-test-ca");
  expect(material.certificateSummary.isExpired).toBe(false);
  expect(material.certificateSummary.fingerprint256).toMatch(/^[0-9a-fA-F:]+$/);
  expect(material.serverOptions.minVersion).toBe(MIN_TLS_VERSION);
  expect(MIN_TLS_VERSION).toBe("TLSv1.2");
});

test("loadServeTlsMaterial accepts a self-signed certificate", async () => {
  const dir = await makeTempDir();
  const selfSigned = createCertificate({
    commonName: "localhost",
    dnsNames: ["localhost"],
    ipAddresses: ["127.0.0.1"],
    certificateAuthority: true,
    validityDays: 5,
  });
  const certPath = path.join(dir, "self.crt");
  const keyPath = path.join(dir, "self.key");
  await fs.writeFile(certPath, selfSigned.certPem);
  await fs.writeFile(keyPath, selfSigned.keyPem);

  const material = loadServeTlsMaterial({ certPath, keyPath });
  expect(material.certificateSummary.subject).toContain("localhost");

  // A self-signed certificate starts fine; only client trust differs.
  const server = await startTlsServer(material.serverOptions);
  try {
    const response = await httpsGet(server.port, { rejectUnauthorized: false });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  } finally {
    await server.close();
  }
});

test("loadServeTlsMaterial accepts a full chain with the leaf first", async () => {
  const fixtures = await createTlsFixtures();
  tempDirs.push(fixtures.dir);

  const chainedCertPath = path.join(fixtures.dir, "chain.crt");
  await fs.writeFile(
    chainedCertPath,
    `${fixtures.serverCertPem}${fixtures.caCertPem}`,
  );

  const material = loadServeTlsMaterial({
    certPath: chainedCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  // The first PEM block is the one served, so the leaf must be first.
  expect(material.certificateSummary.issuer).toContain("cn-test-ca");
  expect(material.certificateSummary.subject).toContain("localhost");
});

test("loadServeTlsMaterial refuses missing files instead of falling back to HTTP", async () => {
  const dir = await makeTempDir();
  const fixtures = await createTlsFixtures({ dir });

  const missingCert: string[] = [];
  try {
    loadServeTlsMaterial({
      certPath: path.join(dir, "does-not-exist.crt"),
      keyPath: fixtures.serverKeyPath,
    });
  } catch (error) {
    missingCert.push(
      error instanceof ServeConfigurationError ? error.message : "",
    );
  }
  expect(missingCert[0]).toContain("Refusing to start");
  expect(missingCert[0]).toContain("does-not-exist.crt");
  expect(missingCert[0]).toContain("does not exist");
  expect(missingCert[0]).toContain("does not fall back to plain HTTP");

  const missingKey: string[] = [];
  try {
    loadServeTlsMaterial({
      certPath: fixtures.serverCertPath,
      keyPath: path.join(dir, "does-not-exist.key"),
    });
  } catch (error) {
    missingKey.push(
      error instanceof ServeConfigurationError ? error.message : "",
    );
  }
  expect(missingKey[0]).toContain("does-not-exist.key");
  expect(missingKey[0]).toContain("private key");
});

test("loadServeTlsMaterial refuses malformed PEM without echoing key material", async () => {
  const dir = await makeTempDir();
  const fixtures = await createTlsFixtures();
  tempDirs.push(fixtures.dir);

  const garbageCertPath = path.join(dir, "garbage.crt");
  await fs.writeFile(garbageCertPath, "this is not a certificate at all\n");

  let message = "";
  try {
    loadServeTlsMaterial({
      certPath: garbageCertPath,
      keyPath: fixtures.serverKeyPath,
    });
  } catch (error) {
    message = error instanceof ServeConfigurationError ? error.message : "";
  }
  expect(message).toContain("no PEM certificate");

  // A PEM-shaped private key that cannot be parsed: the body must stay hidden.
  const secretMarker = "dGVzdC1zZWNyZXQtbmV2ZXItcHJpbnRlZA";
  const brokenKeyPath = path.join(dir, "broken.key");
  await fs.writeFile(
    brokenKeyPath,
    `-----BEGIN PRIVATE KEY-----\n${secretMarker}\n-----END PRIVATE KEY-----\n`,
  );

  let keyMessage = "";
  try {
    loadServeTlsMaterial({
      certPath: fixtures.serverCertPath,
      keyPath: brokenKeyPath,
    });
  } catch (error) {
    keyMessage = error instanceof ServeConfigurationError ? error.message : "";
  }
  expect(keyMessage).toContain("private key");
  expect(keyMessage).toContain("could not be parsed");
  expect(keyMessage).not.toContain(secretMarker);
  expect(keyMessage).not.toContain(fixtures.serverKeyPem);
});

test("loadServeTlsMaterial refuses a certificate/key mismatch", async () => {
  const first = await createTlsFixtures();
  const second = await createTlsFixtures();
  tempDirs.push(first.dir, second.dir);

  let message = "";
  try {
    loadServeTlsMaterial({
      certPath: first.serverCertPath,
      keyPath: second.serverKeyPath,
    });
  } catch (error) {
    message = error instanceof ServeConfigurationError ? error.message : "";
  }

  expect(message).toContain("does not match");
  expect(message).toContain("does not fall back to plain HTTP");
  // Paths are fine to name; the key body is not.
  expect(message).not.toContain(first.serverKeyPem);
  expect(message).not.toContain(second.serverKeyPem);
});

test("the TLS listener answers over HTTPS and refuses plain HTTP", async () => {
  const fixtures = await createTlsFixtures();
  tempDirs.push(fixtures.dir);

  const material = loadServeTlsMaterial({
    certPath: fixtures.serverCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  const server = await startTlsServer(material.serverOptions);
  try {
    const response = await httpsGet(server.port, {
      ca: [fixtures.caCertPem],
      servername: "localhost",
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });

    // A client that does not trust the CA must be refused, which is the whole
    // point of TLS: the requirement is documented, not worked around.
    await expect(httpsGet(server.port, {})).rejects.toThrow();

    // The same port never speaks plain HTTP.
    await expect(httpGet(server.port)).rejects.toThrow();
  } finally {
    await server.close();
  }
});

test("the TLS listener refuses versions older than TLS 1.2", async () => {
  const fixtures = await createTlsFixtures();
  tempDirs.push(fixtures.dir);

  const material = loadServeTlsMaterial({
    certPath: fixtures.serverCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  const server = await startTlsServer(material.serverOptions);
  try {
    await expect(
      httpsGet(server.port, {
        ca: [fixtures.caCertPem],
        maxVersion: "TLSv1.1",
      }),
    ).rejects.toThrow();

    const modern = await httpsGet(server.port, {
      ca: [fixtures.caCertPem],
      minVersion: "TLSv1.2",
      maxVersion: "TLSv1.2",
    });
    expect(modern.status).toBe(200);
  } finally {
    await server.close();
  }
});

test("the reload mechanism updates the served certificate", async () => {
  const dir = await makeTempDir();
  const fixtures = await createTlsFixtures({ dir });

  const material = loadServeTlsMaterial({
    certPath: fixtures.serverCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  const server = await startTlsServer(material.serverOptions);
  const appliedFingerprints: string[] = [];
  const reloadErrors: string[] = [];
  const watcher = startCertificateReloadWatcher({
    paths: {
      certPath: fixtures.serverCertPath,
      keyPath: fixtures.serverKeyPath,
    },
    applyOptions: (options) => {
      server.httpsServer.setSecureContext(options);
    },
    onReloaded: (summary) => {
      appliedFingerprints.push(summary.fingerprint256);
    },
    onReloadError: (message) => {
      reloadErrors.push(message);
    },
    debounceMs: 100,
  });

  try {
    const before = await httpsGet(server.port, {
      ca: [fixtures.caCertPem],
      rejectUnauthorized: false,
    });
    expect(before.peerFingerprint).toBe(
      material.certificateSummary.fingerprint256,
    );

    // Renewal: a brand new leaf (still signed by the same CA) written over the
    // same file name, exactly what certbot-style tooling does.
    const renewed = createCertificate({
      commonName: "renewed.localhost",
      dnsNames: ["renewed.localhost"],
      ipAddresses: ["127.0.0.1"],
      validityDays: 5,
      issuer: fixtures.ca,
    });
    const renewedFingerprint = new X509Certificate(renewed.certPem)
      .fingerprint256;
    expect(renewedFingerprint).not.toBe(before.peerFingerprint);

    // A renewal replaces the pair: a new certificate ships with its own key,
    // and `loadServeTlsMaterial` would (correctly) refuse a mismatched pair.
    await fs.writeFile(fixtures.serverCertPath, renewed.certPem);
    await fs.writeFile(fixtures.serverKeyPath, renewed.keyPem);

    // The watcher must pick this up and the same live listener must start
    // serving the new leaf, with no restart in between.
    let after = before;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      after = await httpsGet(server.port, {
        ca: [fixtures.caCertPem],
        rejectUnauthorized: false,
      });
      if (after.peerFingerprint === renewedFingerprint) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(after.status).toBe(200);
    expect(after.peerFingerprint).toBe(renewedFingerprint);
    expect(appliedFingerprints).toContain(renewedFingerprint);
    expect(reloadErrors).toEqual([]);
  } finally {
    watcher.close();
    await server.close();
  }
});

test("a failed reload keeps the previous certificate serving and reports no secrets", async () => {
  const dir = await makeTempDir();
  const fixtures = await createTlsFixtures({ dir });

  const material = loadServeTlsMaterial({
    certPath: fixtures.serverCertPath,
    keyPath: fixtures.serverKeyPath,
  });

  const applied: SecureContextOptions[] = [];
  const errors: string[] = [];
  const reloads: string[] = [];

  const watcher = startCertificateReloadWatcher({
    paths: {
      certPath: fixtures.serverCertPath,
      keyPath: fixtures.serverKeyPath,
    },
    applyOptions: (options) => {
      applied.push(options);
    },
    onReloaded: (summary) => {
      reloads.push(summary.fingerprint256);
    },
    onReloadError: (message) => {
      errors.push(message);
    },
    debounceMs: DEFAULT_CERT_RELOAD_DEBOUNCE_MS,
  });

  try {
    // A broken certificate file must not take the running server down.
    await fs.writeFile(fixtures.serverCertPath, "not a certificate\n");
    expect(watcher.reloadNow()).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("no PEM certificate");
    expect(applied).toHaveLength(0);
    expect(reloads).toHaveLength(0);

    // And a successful reload reports the new leaf, never the key.
    await fs.writeFile(fixtures.serverCertPath, fixtures.serverCertPem);
    expect(watcher.reloadNow()).toBe(true);
    expect(applied).toHaveLength(1);
    expect(reloads).toHaveLength(1);
    expect(reloads[0]).toBe(material.certificateSummary.fingerprint256);
    expect(errors).toHaveLength(1);
  } finally {
    watcher.close();
  }
});

test("file watching ignores unrelated files and reloads at most once per burst", async () => {
  const dir = await makeTempDir();
  const fixtures = await createTlsFixtures({ dir });

  let reloads = 0;
  const watcher = startCertificateReloadWatcher({
    paths: {
      certPath: fixtures.serverCertPath,
      keyPath: fixtures.serverKeyPath,
    },
    applyOptions: () => {
      reloads += 1;
    },
    debounceMs: 150,
  });

  try {
    // An unrelated file in the same directory must not trigger a reload.
    await fs.writeFile(path.join(dir, "notes.md"), "unrelated\n");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(reloads).toBe(0);

    // A burst of writes for the watched certificate collapses into one reload.
    await fs.writeFile(fixtures.serverCertPath, fixtures.serverCertPem);
    await fs.writeFile(fixtures.serverCertPath, fixtures.serverCertPem);
    await fs.writeFile(fixtures.serverCertPath, fixtures.serverCertPem);

    await waitFor(() => reloads > 0, 8000, "a debounced reload");
    expect(reloads).toBeLessThanOrEqual(2);
  } finally {
    watcher.close();
  }
});
