import type { CommunityCatalog } from "core/llm/communityCatalog.js";
import {
  createCommunityRefresher,
  loadCommunityPrices,
  needsCommunityPrice,
} from "core/llm/communityCatalogStore.js";
import {
  createOpenRouterRefresher,
  underTestRunner,
  type ModelCatalogRefresher,
} from "core/llm/modelCatalogRefresh.js";
import { loadOpenRouterPrices } from "core/llm/modelCatalogStore.js";

import { userRequestOptions } from "./commands/models.js";
import { logger } from "./util/logger.js";

let refresher: ModelCatalogRefresher | undefined;
let communityRefresher: ModelCatalogRefresher<CommunityCatalog> | undefined;

type ModelId =
  { provider: string; model: string; apiBase?: string } | null | undefined;

/** How long a check waits for the configuration to load before giving up. */
export const CONFIG_WAIT_MS = 60_000;
const CONFIG_POLL_MS = 500;

/**
 * `read()` once it returns a value, asked again every half second for up to
 * a minute: the first check fires one to three seconds after start-up, and
 * the configuration may load later than that. The timers do not keep the
 * process alive, and nothing in a run waits for this.
 */
async function whenLoaded<T>(
  read: () => T | null | undefined,
): Promise<T | undefined> {
  const deadline = Date.now() + CONFIG_WAIT_MS;
  for (;;) {
    let value: T | null | undefined;
    try {
      value = read();
    } catch {
      value = undefined;
    }
    if (value !== null && value !== undefined) return value;
    if (Date.now() >= deadline) return undefined;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, CONFIG_POLL_MS);
      (t as { unref?: () => void }).unref?.();
    });
  }
}

/**
 * Whether a configured model is served by OpenRouter. The terminal agent
 * reads OpenRouter's list for one thing, the price of an `openrouter` model,
 * so with none configured the list is not downloaded.
 */
export function usesOpenRouter(providers: readonly string[]): boolean {
  return providers.some((p) => p?.toLowerCase() === "openrouter");
}

/**
 * Whether the run's model has no price from the provider's list or the
 * curated tables, and is one the community catalogue could price: not a
 * provider it does not map, not a server on this machine or network.
 */
export function modelUnpriced(model: ModelId): boolean {
  try {
    return !!model && needsCommunityPrice(model);
  } catch {
    return false;
  }
}

/**
 * The downloaded prices this process prices with: OpenRouter's list and the
 * community catalogue (models.dev), each a file read that honours model
 * information updates (`off` uses neither). Loaded together so a community
 * price is never asked for where OpenRouter's list has one.
 */
export function loadDownloadedPrices(): void {
  try {
    loadOpenRouterPrices();
    loadCommunityPrices();
  } catch (e) {
    logger.debug(`Could not read the downloaded prices: ${String(e)}`);
  }
}

/**
 * Model information updates for the terminal agent, the same setting the
 * IDEs read (`modelCatalog:` in the user-level config.yaml, or
 * `CONTINUOUS_MODEL_INFO_UPDATES`). With `automatic` (the default) a stale
 * OpenRouter list is refreshed in the background, but only while a
 * configured model is served by OpenRouter (`configuredProviders`): the
 * first check runs one to three seconds after start-up, waits for the
 * configuration to load, and later ones run while the session lasts.
 * The community catalogue (models.dev) is checked on the same timing and
 * downloaded only while `currentModel` has no price from a better source
 * and is one models.dev could price.
 * The timers do not keep the process alive and a run never waits for them;
 * a run that ends sooner simply makes no request, and one that ends during
 * a download leaves the copy on disk as it was.
 */
export function startModelInfoRefresh(
  create: typeof createOpenRouterRefresher = createOpenRouterRefresher,
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    /** The run's model, read at each check (it is chosen after start-up). */
    currentModel?: () => ModelId;
    /**
     * The provider of every configured model, or undefined while the
     * configuration has not loaded. Read at each check.
     */
    configuredProviders?: () => readonly string[] | undefined;
    createCommunity?: typeof createCommunityRefresher;
  } = {},
): ModelCatalogRefresher | undefined {
  if (refresher || underTestRunner(env)) return refresher;
  loadDownloadedPrices();
  const configuredProviders = opts.configuredProviders;
  refresher = create({
    requestOptions: () => userRequestOptions() as never,
    log: (m) => logger.debug(m),
    ...(configuredProviders
      ? {
          wanted: async () =>
            usesOpenRouter((await whenLoaded(configuredProviders)) ?? []),
        }
      : {}),
  });
  refresher.start({ delayMs: 1000, jitterMs: 2000 });
  const currentModel = opts.currentModel;
  if (currentModel) {
    communityRefresher = (opts.createCommunity ?? createCommunityRefresher)({
      unpriced: async () => modelUnpriced(await whenLoaded(currentModel)),
      requestOptions: () => userRequestOptions() as never,
      log: (m) => logger.debug(m),
    });
    communityRefresher.start({ delayMs: 1000, jitterMs: 2000 });
  }
  return refresher;
}

export function stopModelInfoRefresh(): void {
  refresher?.stop();
  refresher = undefined;
  communityRefresher?.stop();
  communityRefresher = undefined;
}
