// File name: starttls-client.ts
// © 2026 Schwarzemona All rights reserved.
import http from "http";
import net from "net";
import type { TLSSocket } from "tls";
import tls from "tls";

/**
 * Client half of the `cn serve` STARTTLS handshake, shared by the unit and e2e
 * suites.
 *
 * The stdlib client cannot be pointed at a socket whose TLS handshake already
 * happened: an `https.Agent` renegotiates, and an `http.Agent` whose
 * `createConnection` returns that socket ends up with two parsers fighting over
 * it. So the HTTP/1.1 framing is driven by hand here, which also proves the
 * server really speaks plain HTTP/1.1 once the upgrade is done.
 */

export interface StartTlsResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface StartTlsRequest {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export class SocketHttpClient {
  private readonly socket: TLSSocket;
  private leftover = Buffer.alloc(0);

  constructor(socket: TLSSocket) {
    this.socket = socket;
  }

  request(options: StartTlsRequest): Promise<StartTlsResponse> {
    return new Promise((resolve, reject) => {
      const lines = [
        `${options.method ?? "GET"} ${options.path} HTTP/1.1`,
        "Host: 127.0.0.1",
        "connection: keep-alive",
      ];
      for (const [name, value] of Object.entries(options.headers ?? {})) {
        lines.push(`${name}: ${value}`);
      }
      const body = options.body ?? "";
      lines.push(`content-length: ${Buffer.byteLength(body, "utf8")}`);

      const onData = (chunk: Buffer): void => {
        this.leftover = Buffer.concat([this.leftover, chunk]);
        const parsed = this.parse();
        if (parsed) {
          cleanup();
          resolve(parsed);
        }
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const onClose = (): void => {
        cleanup();
        reject(new Error("connection closed before the response was complete"));
      };
      const cleanup = (): void => {
        this.socket.off("data", onData);
        this.socket.off("error", onError);
        this.socket.off("close", onClose);
      };

      this.socket.on("data", onData);
      this.socket.on("error", onError);
      this.socket.on("close", onClose);
      this.socket.write(`${lines.join("\r\n")}\r\n\r\n${body}`);
    });
  }

  /** Consumes one complete response from the buffer, or null when incomplete. */
  private parse(): StartTlsResponse | null {
    const headerEnd = this.leftover.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      return null;
    }

    const head = this.leftover.subarray(0, headerEnd).toString("utf8");
    const [statusLine = "", ...headerLines] = head.split("\r\n");
    const status = Number(statusLine.split(" ")[1] ?? "0");
    const headers: Record<string, string> = {};
    for (const line of headerLines) {
      const split = line.indexOf(":");
      if (split === -1) {
        continue;
      }
      headers[line.slice(0, split).trim().toLowerCase()] = line
        .slice(split + 1)
        .trim();
    }

    const rest = this.leftover.subarray(headerEnd + 4);

    if (
      (headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
    ) {
      const decoded: Buffer[] = [];
      let cursor = 0;
      for (;;) {
        const lineEnd = rest.indexOf("\r\n", cursor);
        if (lineEnd === -1) {
          return null;
        }
        const size = Number.parseInt(
          rest.subarray(cursor, lineEnd).toString("utf8"),
          16,
        );
        if (!Number.isFinite(size) || size < 0) {
          return null;
        }
        if (size === 0) {
          cursor = lineEnd + 2;
          break;
        }
        const chunkEnd = lineEnd + 2 + size;
        if (rest.length < chunkEnd + 2) {
          return null;
        }
        decoded.push(rest.subarray(lineEnd + 2, chunkEnd));
        cursor = chunkEnd + 2;
      }
      this.leftover = rest.subarray(cursor);
      return {
        status,
        headers,
        body: Buffer.concat(decoded).toString("utf8"),
      };
    }

    const needed = Number(headers["content-length"] ?? "0");
    if (rest.length < needed) {
      return null;
    }
    const body = rest.subarray(0, needed).toString("utf8");
    this.leftover = rest.subarray(needed);
    return { status, headers, body };
  }
}

export interface StartTlsUpgradeResult {
  /** The 101 response the server sent before the handshake. */
  upgradeResponse: {
    statusCode: number;
    headers: http.IncomingHttpHeaders;
  };
  tlsSocket: TLSSocket;
  client: SocketHttpClient;
  close: () => void;
}

/**
 * Sends the upgrade request, waits for `101 Switching Protocols`, then completes
 * the TLS handshake on the same socket.
 */
export function connectWithStartTls(options: {
  host?: string;
  port: number;
  ca: string[];
  upgradeToken?: string;
  requestPath?: string;
  servername?: string;
}): Promise<StartTlsUpgradeResult> {
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host,
        port: options.port,
        path: options.requestPath ?? "/health",
        headers: {
          Connection: "Upgrade",
          Upgrade: options.upgradeToken ?? "TLS/1.2",
        },
      },
      (res) => {
        res.resume();
        reject(new Error(`expected an upgrade, got status ${res.statusCode}`));
      },
    );

    req.on("upgrade", (res, socket, head) => {
      if (head.length > 0) {
        reject(new Error(`unexpected ${head.length} bytes after the 101`));
        return;
      }
      if (res.statusCode !== 101) {
        reject(new Error(`expected 101, got ${res.statusCode}`));
        return;
      }

      const tlsSocket = tls.connect(
        {
          socket,
          ca: options.ca,
          servername: options.servername ?? "localhost",
          ALPNProtocols: ["http/1.1"],
        },
        () => {
          const client = new SocketHttpClient(tlsSocket);
          resolve({
            upgradeResponse: {
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
            },
            tlsSocket,
            client,
            close: () => {
              tlsSocket.destroy();
            },
          });
        },
      );
      tlsSocket.on("error", (error) => {
        reject(error);
      });
    });

    req.on("error", (error) => {
      reject(error);
    });
    req.end();
  });
}

/** Sends a raw plaintext request and resolves with the first response bytes. */
export function rawPlaintextRequest(options: {
  host?: string;
  port: number;
  payload: string;
  timeoutMs?: number;
}): Promise<string> {
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolve, reject) => {
    const socket = net.connect(options.port, host, () => {
      socket.write(options.payload);
    });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      data += chunk;
      if (data.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(data);
      }
    });
    socket.on("close", () => {
      resolve(data);
    });
    socket.on("error", (error) => {
      reject(error);
    });
    if (options.timeoutMs) {
      setTimeout(() => {
        socket.destroy();
        resolve(data);
      }, options.timeoutMs);
    }
  });
}

/** One plaintext HTTP request, for asserting the 426 refusal. */
export function plainHttpRequest(options: {
  host?: string;
  port: number;
  method?: string;
  path: string;
  body?: string;
}): Promise<{ status: number; body: string }> {
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host,
        port: options.port,
        method: options.method ?? "GET",
        path: options.path,
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", (error) => {
      reject(error);
    });
    req.end(options.body);
  });
}
