// File name: serve.httpErrors.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { Duplex } from "stream";

import {
  BAD_REQUEST_ERROR,
  createClientErrorHandler,
  nodeErrorCode,
  type ClientErrorInfo,
} from "./serve.httpErrors.js";

/**
 * The handler is exercised against a stand-in socket: what matters is which
 * branch runs, what reaches the log, and that the socket is always closed.
 */
class FakeSocket {
  writable = true;
  written: string | null = null;
  destroyed = false;

  end(chunk: string): void {
    this.written = chunk;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

function asDuplex(socket: FakeSocket): Duplex {
  return socket as unknown as Duplex;
}

describe("nodeErrorCode", () => {
  it("prefers the node code and falls back to the error name", () => {
    expect(
      nodeErrorCode(Object.assign(new Error("boom"), { code: "ECONNRESET" })),
    ).toBe("ECONNRESET");
    expect(nodeErrorCode(new TypeError("bad"))).toBe("TypeError");
    expect(nodeErrorCode("nope")).toBe("unknown-error");
  });
});

describe("createClientErrorHandler", () => {
  it("records the stage and code for a parse error and answers with 400 JSON", () => {
    const seen: ClientErrorInfo[] = [];
    const handler = createClientErrorHandler("starttls-plain-stage", (info) => {
      seen.push(info);
    });
    const socket = new FakeSocket();

    handler(
      Object.assign(new Error("Invalid method"), {
        code: "HPE_INVALID_METHOD",
      }),
      asDuplex(socket),
    );

    expect(seen).toEqual([
      { stage: "starttls-plain-stage", code: "HPE_INVALID_METHOD" },
    ]);
    expect(socket.written).toContain("HTTP/1.1 400 Bad Request");
    expect(socket.written).toContain(BAD_REQUEST_ERROR);
    expect(socket.written).toContain("connection: close");
    expect(socket.destroyed).toBe(true);
  });

  it("declares a content length that matches the body it sends", () => {
    const handler = createClientErrorHandler("plain-stage");
    const socket = new FakeSocket();
    handler(
      Object.assign(new Error("bad"), { code: "HPE_INVALID_HEADER_TOKEN" }),
      asDuplex(socket),
    );

    const declared = Number(
      /content-length: (\d+)/i.exec(socket.written ?? "")?.[1] ?? "-1",
    );
    const body = socket.written?.split("\r\n\r\n")[1] ?? "";
    expect(declared).toBe(Buffer.byteLength(body, "utf8"));
  });

  it("writes nothing for a socket-level error, and still closes the socket", () => {
    const seen: ClientErrorInfo[] = [];
    const handler = createClientErrorHandler("tls-stage", (info) => {
      seen.push(info);
    });
    const socket = new FakeSocket();

    handler(
      Object.assign(new Error("aborted"), { code: "ECONNRESET" }),
      asDuplex(socket),
    );

    expect(seen).toEqual([{ stage: "tls-stage", code: "ECONNRESET" }]);
    expect(socket.written).toBeNull();
    expect(socket.destroyed).toBe(true);
  });

  it("does not write to a socket that can no longer take it", () => {
    const handler = createClientErrorHandler("plain-stage");
    const socket = new FakeSocket();
    socket.writable = false;

    handler(
      Object.assign(new Error("bad"), { code: "HPE_INVALID_METHOD" }),
      asDuplex(socket),
    );

    expect(socket.written).toBeNull();
    expect(socket.destroyed).toBe(true);
  });
});
