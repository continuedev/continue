import type { AssistantUnrolled } from "@continuedev/config-yaml";
import fetch, { type RequestInit, type Response } from "node-fetch";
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
      const response = await fetch(url.toString(), init as RequestInit);

      return response as unknown as Response;
    },
  });
}
