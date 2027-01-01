import { maskJsonTextForDisplay } from "core/tools/permissions/displayJsonText.js";
import {
  maskArgsForDisplay,
  maskNamedForDisplay,
} from "core/tools/permissions/displayMask.js";
import { scrubDeep } from "core/util/secretScan/index.js";

/**
 * A copy of a JSON-shaped value for a reader outside this process: the
 * supervisor of `serve` (`GET /state`) or the editor on the other end of ACP.
 * Every string goes through the display masker (the audit trail's passes plus
 * secret-named assignments), then the shared secret scanner runs over what is
 * left. Keys, numbers and shape are kept; the input is not changed.
 *
 * A call's arguments inside it (`ARGUMENT_FIELDS`) are also hidden by their
 * names, as every other view of arguments hides them, and so is their text
 * (`arguments`).
 *
 * Display only: the model and the tools always get the real text. Best
 * effort, like every pattern masker: a secret in a shape nobody listed passes.
 */
export function maskForSupervisor<T>(value: T): T {
  return scrubDeep(maskArgsForDisplay(maskToolArguments(value)));
}

const ARGUMENT_FIELDS = new Set([
  "toolArgs",
  "parsedArgs",
  "processedArgs",
  "rawInput",
]);

function maskToolArguments<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskToolArguments) as unknown as T;
  if (!value || typeof value !== "object") return value;
  // A Date and the like serialise themselves
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      ARGUMENT_FIELDS.has(key)
        ? maskNamedForDisplay(v)
        : key === "arguments" && typeof v === "string"
          ? maskJsonTextForDisplay(v)
          : maskToolArguments(v),
    ]),
  ) as T;
}
