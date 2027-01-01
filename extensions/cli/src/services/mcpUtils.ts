import { decodeFQSN, getTemplateVariables } from "@continuedev/config-yaml";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";

/**
 * The HTTP status an MCP transport error carries. The SDK's SseError and
 * StreamableHTTPError put the response's status in `code`; other clients use
 * `status`. Read from the field, not the class, so an error from a second
 * copy of the SDK is still understood.
 */
export function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, status } = error as { code?: unknown; status?: unknown };
  if (typeof code === "number") return code;
  if (typeof status === "number") return status;
  return undefined;
}

/**
 * Whether the server refused the connection for lack of credentials: an HTTP
 * 401, or the SDK's UnauthorizedError. Nothing else counts. A 405 is how a
 * server without the streamable HTTP transport answers, not a sign-in
 * request, and a "401" that only appears in an error's text is not a status.
 */
export function isAuthError(error: unknown): boolean {
  if (error instanceof UnauthorizedError) return true;
  return httpStatusOf(error) === 401;
}

/** The headers the 2026-07-28 probe and its requests carry: the configured ones plus the bearer key. */
export function modernProbeHeaders(
  config: {
    name: string;
    requestOptions?: { headers?: Record<string, string> };
    apiKey?: string;
  },
  apiKeyCache: Map<string, string>,
): Record<string, string> {
  const cachedApiKey = apiKeyCache.get(config.name);
  const key = config.apiKey ?? cachedApiKey;
  return {
    ...config.requestOptions?.headers,
    ...((config.apiKey || cachedApiKey) && { Authorization: `Bearer ${key}` }),
  };
}

/**
 * What to say when a server's entry still has `secrets.` references that
 * were not filled in, or undefined when it has none.
 */
export function unresolvedSecretsMessage(serverConfig: {
  name: string;
}): string | undefined {
  const unrendered = getTemplateVariables(JSON.stringify(serverConfig))
    .filter((v) => v.startsWith("secrets."))
    .map((v) => decodeFQSN(v.replace("secrets.", "")).secretName);
  if (unrendered.length === 0) return undefined;
  return `${serverConfig.name} MCP Server has unresolved secrets: ${unrendered.join(", ")}
Set each secret as an environment variable or in a .env file (~/.continuous/.env, .continuous/.env, .continue/.env or .env in the project). Secrets are never fetched from a server.`;
}
