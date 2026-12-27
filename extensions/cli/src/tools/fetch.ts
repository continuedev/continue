import type { ContextItem, FetchFunction, ToolExtras } from "core/index.js";
import { fetchUrlContentTool } from "core/tools/definitions/fetchUrlContent.js";
import { fetchUrlContentImpl } from "core/tools/implementations/fetchUrlContent.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { urlReviewReason } from "core/util/fetchUrlSafety.js";
import { modelToolFetch } from "core/util/modelToolFetch.js";

import { getServiceSync, SERVICE_NAMES } from "../services/index.js";
import type { ConfigServiceState } from "../services/types.js";
import {
  parseEnvNumber,
  truncateOutputFromEnd,
} from "../util/truncateOutput.js";

import { Tool } from "./types.js";
import { secretQueriesAllowed } from "./workspaceBoundary.js";

// Output truncation defaults
const DEFAULT_FETCH_MAX_CHARS = 20000;

function getFetchMaxChars(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_FETCH_MAX_OUTPUT_LENGTH,
    DEFAULT_FETCH_MAX_CHARS,
  );
}

/** The loaded config, or null when there is none in this process. */
function loadedConfig(): ConfigServiceState["config"] {
  try {
    return (
      getServiceSync<ConfigServiceState>(SERVICE_NAMES.CONFIG).value?.config ??
      null
    );
  } catch {
    // no config service in this process
    return null;
  }
}

/**
 * The fetch the IDE gives this tool (`modelToolFetch`): the pinned `lookup`
 * of a checked address is honoured, and proxy, CA bundle, certificate and
 * TLS settings from the person's `requestOptions` apply. Their `headers` go
 * only to the origins of the configured models. Without a loaded config the
 * transport defaults (HTTPS_PROXY, the system CA store) still apply.
 */
export function guardedToolFetch(
  config: ConfigServiceState["config"] = loadedConfig(),
): FetchFunction {
  return modelToolFetch({
    requestOptions: config?.requestOptions,
    modelsByRole: { chat: (config?.models ?? []) as never[] },
  });
}

export const fetchTool: Tool = {
  name: "Fetch",
  displayName: "Fetch",
  description:
    "Fetches content from a URL, converts to markdown, and handles long content with truncation",
  parameters: {
    type: "object",
    required: ["url"],
    properties: {
      url: {
        type: "string",
        description: "The URL to fetch content from",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  evaluateToolCallPolicy: (basePolicy, args, processedArgs) =>
    fetchUrlContentTool.evaluateToolCallPolicy?.(
      basePolicy,
      args,
      processedArgs,
    ) ?? basePolicy,
  // A URL carrying credentials or a long encoded value asks at the default
  // levels and is refused headless, as in the IDE: the CLI's own `allow` for
  // Fetch does not lift the tool's own ask.
  ownAskReason: (args) => {
    const why = urlReviewReason(args.url);
    return why
      ? `This URL carries ${why}, the shape of data being sent out through the address, so it asks first.`
      : undefined;
  },
  preprocess: async (args) => {
    // Resolve before the permission check so a private address asks. The
    // result (`nonPublic`: also a name that resolves to nothing here and has
    // no delegated top-level domain, such as `wiki`) goes to the check.
    const processedArgs = await fetchUrlContentTool.preprocessArgs?.(args, {
      ide: {} as never,
    });
    return {
      ...(processedArgs ? { processedArgs } : {}),
      preview: [
        {
          type: "text",
          content: `Will fetch: ${args.url}`,
        },
      ],
      args,
    };
  },
  run: async (args: { url: string }): Promise<string> =>
    (await fetchWithOutcome(args)).output,
};

/** What `Fetch` returns, and the outcome code the IDE puts on its item's `status`. */
export interface FetchResult {
  output: string;
  /**
   * `ok`, or the typed outcome (`not-found`, `rate-limited`, ...) of
   * core/util/web/outcomes.ts. The CLI's `Tool.run` returns text only, so the
   * text carries everything the model needs; the code is for callers and
   * tests that match it without parsing text.
   */
  status: string;
}

/**
 * The CLI `Fetch`: the core fetch_url_content implementation, so a typed
 * outcome (a 404, a 429 with its Retry-After, a DNS failure) comes back as
 * the same text the IDE gives, a normal result rather than a thrown error.
 */
export async function fetchWithOutcome(args: {
  url: string;
}): Promise<FetchResult> {
  const { url } = args;

  // Suppress console errors from JSDOM CSS parsing
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    // The core implementation marks the page as untrusted (`web.spotlight`).
    // The CLI's own cap goes to it, so it cuts the page and not a marker; the
    // note that it cut goes after the items, outside the markers.
    const maxChars = getFetchMaxChars();
    let cut = 0;
    const contextItems = await fetchUrlContentImpl(
      { url },
      {
        fetch: guardedToolFetch(loadedConfig()),
        allowSecretQueries: secretQueriesAllowed(),
      } as ToolExtras,
      (page) => {
        const { output, wasTruncated } = truncateOutputFromEnd(page, maxChars);
        if (!wasTruncated) return page;
        const kept = output.slice(0, output.lastIndexOf("\n\n("));
        cut += page.length - kept.length;
        return kept;
      },
    );

    if (contextItems.length === 0) {
      throw new ContinueError(
        ContinueErrorReason.Unspecified,
        `Could not fetch content from ${url}`,
      );
    }

    // Format the results for CLI display
    const parts = contextItems.map((item: ContextItem) => item.content);
    if (cut > 0) parts.push(`(${cut} characters of fetched content truncated)`);
    const combinedContent = parts.join("\n\n");
    const status =
      contextItems.find((item: ContextItem) => item.status)?.status ?? "ok";

    return { output: combinedContent, status };
  } catch (error) {
    if (error instanceof ContinueError) {
      throw error;
    }
    throw new Error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    // Restore console.error, on a failure too
    console.error = originalConsoleError;
  }
}
