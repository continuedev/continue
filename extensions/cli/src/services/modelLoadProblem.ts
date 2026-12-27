import { serviceContainer } from "./ServiceContainer.js";
import { SERVICE_NAMES } from "./types.js";

/**
 * Why there is no model: the error the model or the config failed to load
 * with, or undefined while they are fine or still loading.
 */
export function modelLoadProblem(): Error | undefined {
  for (const name of [SERVICE_NAMES.CONFIG, SERVICE_NAMES.MODEL]) {
    const { state, error } = serviceContainer.getSync(name);
    if (state === "error" && error) return error;
  }
  return undefined;
}

/** What to change after a load error. */
export function loadErrorAdvice(error: Error): string {
  return error.name === "ConfigLoadError"
    ? 'Correct what is named above, then start continuous again. "continuous config check" lists what is wrong in your files.'
    : "Change the model in config.yaml as described above, then start continuous again.";
}
