// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { AssistantUnrolled } from "@continuedev/config-yaml";
import nodeFetch, {
  type RequestInit as NodeFetchRequestInit,
  type Response as NodeFetchResponse,
} from "node-fetch";
import OpenAI from "openai";

/**
 * Interface for OpenAI client options with assistant models
 */
interface OpenAIClientOptions {
  /**
   * Models from the assistant configuration
   */
  models?: AssistantUnrolled["models"];

  /**
   * Optional organization ID
   */
  organizationId?: string | null;

  /**
   * Whether to always use the Continue-managed proxy for model requests
   */
  alwaysUseProxy?: boolean;

  /**
   * API key for Continue Hub
   */
  apiKey?: string;

  /**
   * Base URL for the Continue API
   */
  baseURL?: string;
}

/**
 * Create and configure an OpenAI client that uses Continue Hub for authentication
 *
 * @param options - OpenAI client options with assistant models
 * @returns Configured OpenAI client
 */
export function createOpenAIClient({
  apiKey,
  baseURL = "https://api.continue.dev/",
}: OpenAIClientOptions): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: new URL("model-proxy/v1/", baseURL).toString(),
    fetch: async (url, init) => {
      // Using node-fetch explicitly, otherwise `fetch` has shadowing issues
      const response: NodeFetchResponse = await nodeFetch(
        url.toString(),
        init as unknown as NodeFetchRequestInit,
      );

      return response as unknown as Response;
    },
  });
}
