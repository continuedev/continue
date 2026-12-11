import { Aivenue, AivenueClient } from "@aivenue/sdk";
import chalk from "chalk";

import { env } from "./env.js";

/**
 * Initialize the Aivenue SDK with the given parameters
 * @param apiKey - API key to use for authentication
 * @param assistantSlug - Slug of the assistant to use
 * @param organizationId - Optional organization ID
 * @returns Promise resolving to the Aivenue SDK instance
 */
export async function initializeAivenueSDK(
  apiKey: string | undefined,
  assistantSlug: string,
  organizationId?: string,
): Promise<AivenueClient> {
  if (!apiKey) {
    console.error(chalk.red("Error: No API key provided for Aivenue SDK"));
    throw new Error("No API key provided for Aivenue SDK");
  }

  try {
    return await Aivenue.from({
      apiKey,
      assistant: assistantSlug,
      organizationId,
      baseURL: env.apiBase,
    });
  } catch (error) {
    console.error(
      chalk.red("Error initializing Aivenue SDK:"),
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }
}
