// File name: serve.httpErrors.ts
// © 2026 Schwarzemona All rights reserved.
import type { Duplex } from "stream";

/**
 * HTTP-level plumbing shared by every `cn serve` listener.
 *
 * The listeners here are the ones Node does not report on its own: a request it
 * cannot parse is answered by destroying the socket, with nothing written to the
 * log. From the client's side that is indistinguishable from a server that
 * accepted the connection and then said nothing at all, so the code has to be
 * recorded by us.
 */

/** Machine-readable error body for a request the parser rejected. */
export const BAD_REQUEST_ERROR = "bad_request";

/** Non-secret view of one `clientError`, safe to hand to the log. */
export interface ClientErrorInfo {
  /** Which listener saw it, so the log line names the stage. */
  stage: string;
  /** Node's error code. `HPE_*` marks an HTTP parse failure. */
  code: string;
}

/** Reads a node error code without echoing any message content. */
export function nodeErrorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown-error";
}

const BAD_REQUEST_BODY = JSON.stringify({ error: BAD_REQUEST_ERROR });
const BAD_REQUEST_HEADERS =
  "HTTP/1.1 400 Bad Request\r\n" +
  "content-type: application/json\r\n" +
  `content-length: ${String(Buffer.byteLength(BAD_REQUEST_BODY, "utf8"))}\r\n` +
  "connection: close\r\n\r\n";

/**
 * `clientError` handler for a serve listener.
 *
 * Node's own default is to destroy the socket in silence: for a parse error it
 * sends a bare `400` when the socket still accepts writes, and for anything else
 * it just closes. Both cases leave no trace, so this handler records the code,
 * answers a parse error with the same minimal `400` in the API's JSON shape, and
 * closes the socket either way.
 */
export function createClientErrorHandler(
  stage: string,
  onError?: (info: ClientErrorInfo) => void,
): (error: Error, socket: Duplex) => void {
  return (error: Error, socket: Duplex): void => {
    const code = nodeErrorCode(error);
    onError?.({ stage, code });

    // A parse error is the one case where the peer is still expecting a
    // response. A socket-level error (ECONNRESET, EPIPE) means the peer is
    // already gone, and writing to it would only throw again.
    if (code.startsWith("HPE_") && socket.writable) {
      socket.end(BAD_REQUEST_HEADERS + BAD_REQUEST_BODY);
    }
    socket.destroy();
  };
}
