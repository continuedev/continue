// File name: tls-fixtures.ts
// © 2026 Schwarzemona All rights reserved.
import crypto from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";

/**
 * TLS fixtures for tests: X.509 certificates built with Node's standard
 * `crypto` module only, so no test depends on an external `openssl` binary and
 * no private key is ever committed to the repository. Files are always written
 * into a throwaway temp directory that the caller removes.
 */

const derTag = {
  sequence: 0x30,
  set: 0x31,
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  null: 0x05,
  oid: 0x06,
  utf8String: 0x0c,
  utcTime: 0x17,
  booleanTrue: 0xff,
  contextVersion: 0xa0,
  contextExtensions: 0xa3,
  contextDnsName: 0x82,
  contextIpAddress: 0x87,
} as const;

function encodeDer(tag: number, body: Buffer): Buffer {
  if (body.length < 0x80) {
    return Buffer.concat([Buffer.from([tag, body.length]), body]);
  }

  const lengthBytes: number[] = [];
  let remaining = body.length;
  while (remaining > 0) {
    lengthBytes.unshift(remaining & 0xff);
    remaining = remaining >>> 8;
  }

  return Buffer.concat([
    Buffer.from([tag, 0x80 | lengthBytes.length, ...lengthBytes]),
    body,
  ]);
}

const encodeSequence = (...parts: Buffer[]): Buffer =>
  encodeDer(derTag.sequence, Buffer.concat(parts));
const encodeSet = (...parts: Buffer[]): Buffer =>
  encodeDer(derTag.set, Buffer.concat(parts));

function encodeOid(dotted: string): Buffer {
  const components = dotted.split(".").map(Number);
  const bytes: number[] = [components[0] * 40 + components[1]];

  for (const component of components.slice(2)) {
    const chunk: number[] = [];
    let remaining = component;
    do {
      chunk.unshift(remaining & 0x7f);
      remaining = remaining >>> 7;
    } while (remaining > 0);
    for (let index = 0; index < chunk.length - 1; index += 1) {
      chunk[index] |= 0x80;
    }
    bytes.push(...chunk);
  }

  return encodeDer(derTag.oid, Buffer.from(bytes));
}

function encodeInteger(value: Buffer | number): Buffer {
  let bytes = Buffer.isBuffer(value) ? value : Buffer.from([value]);
  while (bytes.length > 1 && bytes[0] === 0) {
    bytes = bytes.subarray(1);
  }
  if (bytes[0] & 0x80) {
    bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  }
  return encodeDer(derTag.integer, bytes);
}

function encodeBitString(contents: Buffer, unusedBits: number): Buffer {
  return encodeDer(
    derTag.bitString,
    Buffer.concat([Buffer.from([unusedBits]), contents]),
  );
}

function encodeUtcTime(date: Date): Buffer {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const text =
    `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return encodeDer(derTag.utcTime, Buffer.from(text, "ascii"));
}

const KEY_USAGE_BITS: Record<string, number> = {
  digitalSignature: 0,
  contentCommitment: 1,
  keyEncipherment: 2,
  dataEncipherment: 3,
  keyAgreement: 4,
  keyCertSign: 5,
  cRLSign: 6,
};

function encodeKeyUsage(usages: string[]): Buffer {
  const bits = usages.map((usage) => {
    const bit = KEY_USAGE_BITS[usage];
    if (bit === undefined) {
      throw new Error(`unknown key usage "${usage}"`);
    }
    return bit;
  });
  const highest = Math.max(...bits);
  const byteCount = Math.floor(highest / 8) + 1;
  const contents = new Array<number>(byteCount).fill(0);
  for (const bit of bits) {
    contents[Math.floor(bit / 8)] |= 0x80 >> (bit % 8);
  }
  return encodeBitString(Buffer.from(contents), byteCount * 8 - (highest + 1));
}

const encodeDistinguishedName = (commonName: string): Buffer =>
  encodeSequence(
    encodeSet(
      encodeSequence(
        encodeOid("2.5.4.3"),
        encodeDer(derTag.utf8String, Buffer.from(commonName, "utf8")),
      ),
    ),
  );

function encodeExtension(
  oid: string,
  critical: boolean,
  value: Buffer,
): Buffer {
  return encodeSequence(
    encodeOid(oid),
    ...(critical
      ? [Buffer.from([0x01, 0x01, derTag.booleanTrue])]
      : [Buffer.alloc(0)]),
    encodeDer(derTag.octetString, value),
  );
}

const toPem = (label: string, der: Buffer): string => {
  const wrapped = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${wrapped.join("\n")}\n-----END ${label}-----\n`;
};

/** ecdsa-with-SHA256: fast to generate and universally accepted by Node's TLS stack. */
const SIGNATURE_OID = "1.2.840.10045.4.3.2";

export interface GeneratedCertificate {
  certPem: string;
  keyPem: string;
  commonName: string;
  privateKey: crypto.KeyObject;
}

export interface CertificateRequest {
  commonName: string;
  dnsNames?: string[];
  ipAddresses?: string[];
  /** true for a CA certificate (self-signed by default). */
  certificateAuthority?: boolean;
  /** Issuer used to sign this certificate; self-signed when omitted. */
  issuer?: GeneratedCertificate;
  validityDays?: number;
}

/**
 * Builds a real X.509v3 certificate (ECDSA P-256, SHA-256) with the extensions
 * a TLS server needs: basicConstraints, keyUsage, extendedKeyUsage and SAN.
 */
export function createCertificate(
  request: CertificateRequest,
): GeneratedCertificate {
  const {
    commonName,
    dnsNames = [],
    ipAddresses = [],
    certificateAuthority = false,
    issuer = undefined,
    validityDays = 30,
  } = request;

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });

  const notBefore = new Date(Date.now() - 5 * 60_000);
  const notAfter = new Date(Date.now() + validityDays * 86_400_000);

  const subjectName = encodeDistinguishedName(commonName);
  const issuerName = encodeDistinguishedName(issuer?.commonName ?? commonName);
  const signingKey = issuer?.privateKey ?? privateKey;

  const keyUsages = certificateAuthority
    ? ["digitalSignature", "keyCertSign", "cRLSign"]
    : ["digitalSignature"];

  const generalNames = encodeSequence(
    ...dnsNames.map((name) =>
      encodeDer(derTag.contextDnsName, Buffer.from(name, "ascii")),
    ),
    ...ipAddresses.map((address) =>
      encodeDer(
        derTag.contextIpAddress,
        Buffer.from(address.split(".").map(Number)),
      ),
    ),
  );

  const extensions: Buffer[] = [
    encodeExtension(
      "2.5.29.19",
      true,
      certificateAuthority
        ? encodeSequence(Buffer.from([0x01, 0x01, derTag.booleanTrue]))
        : encodeSequence(),
    ),
    encodeExtension("2.5.29.15", true, encodeKeyUsage(keyUsages)),
  ];
  if (!certificateAuthority) {
    extensions.push(
      encodeExtension(
        "2.5.29.37",
        false,
        encodeSequence(encodeOid("1.3.6.1.5.5.7.3.1")),
      ),
    );
  }
  if (dnsNames.length > 0 || ipAddresses.length > 0) {
    extensions.push(encodeExtension("2.5.29.17", true, generalNames));
  }

  const serial = crypto.randomBytes(8);
  serial[0] = serial[0] & 0x7f;

  const algorithmIdentifier = encodeSequence(encodeOid(SIGNATURE_OID));
  const tbsCertificate = encodeSequence(
    encodeDer(derTag.contextVersion, encodeInteger(2)),
    encodeInteger(serial),
    algorithmIdentifier,
    issuerName,
    encodeSequence(encodeUtcTime(notBefore), encodeUtcTime(notAfter)),
    subjectName,
    publicKey.export({ type: "spki", format: "der" }),
    encodeDer(derTag.contextExtensions, encodeSequence(...extensions)),
  );

  const signature = crypto.sign("sha256", tbsCertificate, signingKey);
  const certificate = encodeSequence(
    tbsCertificate,
    algorithmIdentifier,
    encodeBitString(signature, 0),
  );

  return {
    certPem: toPem("CERTIFICATE", certificate),
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    commonName,
    privateKey,
  };
}

export interface TlsFixtureSet {
  /** Temp directory holding every file; remove it when the test is done. */
  dir: string;
  caCertPath: string;
  serverCertPath: string;
  serverKeyPath: string;
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  /** CA-signed server key pair, reusable to sign replacement certificates. */
  ca: GeneratedCertificate;
  server: GeneratedCertificate;
}

/**
 * Writes a CA plus a CA-signed server certificate for 127.0.0.1/localhost into a
 * fresh temp directory. Every private key lives only inside that directory.
 */
export async function createTlsFixtures(
  options: { dir?: string; ipAddresses?: string[]; dnsNames?: string[] } = {},
): Promise<TlsFixtureSet> {
  const dir =
    options.dir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "cn-tls-test-")));

  const ca = createCertificate({
    commonName: "cn-test-ca",
    certificateAuthority: true,
    validityDays: 5,
  });
  const server = createCertificate({
    commonName: "localhost",
    dnsNames: options.dnsNames ?? ["localhost"],
    ipAddresses: options.ipAddresses ?? ["127.0.0.1"],
    validityDays: 5,
    issuer: ca,
  });

  const caCertPath = path.join(dir, "ca.crt");
  const serverCertPath = path.join(dir, "server.crt");
  const serverKeyPath = path.join(dir, "server.key");

  await fs.writeFile(caCertPath, ca.certPem);
  await fs.writeFile(serverCertPath, server.certPem);
  await fs.writeFile(serverKeyPath, server.keyPem);

  return {
    dir,
    caCertPath,
    serverCertPath,
    serverKeyPath,
    caCertPem: ca.certPem,
    serverCertPem: server.certPem,
    serverKeyPem: server.keyPem,
    ca,
    server,
  };
}

/** Removes a temp directory created by `createTlsFixtures`. */
export async function removeTlsFixtures(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}
