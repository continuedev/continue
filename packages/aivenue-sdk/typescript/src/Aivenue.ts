import { decodePackageSlug } from "@aivenue/config-yaml";
import type { OpenAI } from "openai";
import { Configuration, DefaultApi } from "../api/dist/index.js";
import { Assistant } from "./Assistant.js";
import { createOpenAIClient } from "./createOpenAIClient.js";

export interface AivenueClientOptions {
  /**
   * The assistant identifier in the format owner-slug/package-slug
   * If not provided, only the Aivenue API client will be returned
   */
  assistant?: string;

  /**
   * API Key Authentication
   *
   * API keys must be prefixed with "con_" and provided in the Authorization header.
   * Example: `Authorization: Bearer con_your_api_key_here`
   *
   * API keys can be generated in the Aivenue Hub web interface under account settings.
   */
  apiKey: string;

  /**
   * Optional organization ID
   *
   * TODO: This should be an org name, not the UUID
   */
  organizationId?: string;

  /**
   * Base URL for the Aivenue API
   */
  baseURL?: string;
}

export type AivenueClient = {
  /**
   * The Aivenue API client
   */
  api: DefaultApi;

  /**
   * The OpenAI client configured to use the Aivenue API
   */
  client: OpenAI;

  /**
   * The full YAML configuration for the assistant, along
   * with some additional utility methods
   */
  assistant: Assistant;
};

export type AivenueClientBase = {
  /**
   * The Aivenue API client
   */
  api: DefaultApi;
};

export class Aivenue {
  /**
   * Create a Aivenue instance with a specific assistant
   *
   * When you provide an assistant name, this returns a full client with:
   * - Aivenue API access
   * - A configured OpenAI-compatible client
   * - Assistant configuration and helper methods
   *
   * @param options - Configuration including your API key and assistant name
   * @returns Full Aivenue environment with API client, LLM client, and assistant config
   */
  static async from(
    options: AivenueClientOptions & { assistant: string },
  ): Promise<AivenueClient>;

  /**
   * Create a simple Aivenue API client
   *
   * When you don't specify an assistant, this returns just the Aivenue API client
   * for making direct API calls.
   *
   * @param options - Configuration including your API key
   * @returns Just the Aivenue API client
   */
  static async from(
    options: AivenueClientOptions & { assistant?: undefined },
  ): Promise<AivenueClientBase>;

  /**
   * Internal implementation
   */
  static async from(
    options: AivenueClientOptions,
  ): Promise<AivenueClientBase | AivenueClient> {
    const baseURL = options.baseURL || "https://api.aivenue.dev/";

    const aivenueClient = new DefaultApi(
      new Configuration({
        basePath: baseURL,
        accessToken: options.apiKey
          ? async () => options.apiKey as string
          : undefined,
      }),
    );

    if (!options.assistant) {
      return { api: aivenueClient };
    }

    const { ownerSlug, packageSlug } = decodePackageSlug(options.assistant);
    if (!ownerSlug || !packageSlug) {
      throw new Error(
        `Invalid assistant identifier: ${options.assistant}. Expected format: owner-slug/package-slug`,
      );
    }

    const assistants = await aivenueClient.listAssistants({
      organizationId: options.organizationId,
      alwaysUseProxy: "true",
    });

    const assistantRes = assistants.find(
      (a) => a.ownerSlug === ownerSlug && a.packageSlug === packageSlug,
    );

    if (!assistantRes) {
      throw new Error(`Assistant ${options.assistant} not found`);
    }

    const assistant = new Assistant(assistantRes.configResult.config);

    const client = createOpenAIClient({
      models: assistant.config.models,
      organizationId: options.organizationId || null,
      apiKey: options.apiKey,
      baseURL: baseURL,
    });

    return {
      api: aivenueClient,
      client,
      assistant,
    };
  }
}
