/**
 * The `environment` field of `GET /state` (plans/ROADMAP.md ENV31): which
 * machine and folder this server acts on, so a client that drives it can show
 * that beside the conversation.
 *
 * It is the session's own disclosure: the fields `continuous doctor env
 * --json` prints, without `placements` and with `gathered`. With the
 * disclosure off it holds `disclosure` only.
 * The facts are read from those rendered texts and never from the raw
 * snapshot, because the renderer has already masked the home folder and the
 * account, withheld the never-send values and applied the detail level. A
 * client is told what the model is told and no more.
 *
 * The session's snapshot is the saved or cached one, or, until the first
 * request has gathered it, the one without git (`gathered: false`), read
 * once and kept. `GET /state` never waits for git or starts it.
 */
import { DISCLOSURE_ENV } from "core/util/environmentDetail.js";
import type {
  Detail,
  FieldReportRow,
  Surface,
} from "core/util/environmentPrompt.js";

import {
  environmentDisclosureDecision,
  environmentReport,
  environmentSurface,
  sessionEnvironment,
  sessionEnvironmentGathered,
} from "../environmentContext.js";

export interface EnvironmentStateSnapshot {
  /** Which texts are in force and the setting that chose them. */
  disclosure: {
    mode: "renderer" | "legacy";
    /** `minimal`, `standard` or `full`; `off` when the mode is `legacy`. */
    level: string;
    /** A flag or setting, `default`, or `CONTINUOUS_ENV_DISCLOSURE`. */
    source: string;
    /** `legacy` or `off`, when `source` is the variable. */
    sourceValue?: string;
    /** `CONTINUOUS_ENV_DISCLOSURE`, when its value was not understood. */
    ignored?: string;
    /** That value. */
    ignoredValue?: string;
  };
  /**
   * Everything below is absent when the disclosure is off (`mode: legacy`):
   * nothing is gathered then, so there is nothing to report.
   */
  surface?: Surface;
  /** The level this session's texts were rendered at. */
  detail?: Detail;
  /**
   * False until the session's snapshot has been gathered (at the first
   * request): the git facts are missing from `firstMessageBlock` until then.
   */
  gathered?: boolean;
  /** The platform lines of the system message. */
  systemLine?: string;
  /** The shell sentence of the terminal tool. */
  toolSentence?: string;
  /** The block on the first user message: date, masked folder, git facts. */
  firstMessageBlock?: string;
  /** Every contract field: where it goes, its state, the setting that changes it. */
  fields?: FieldReportRow[];
  /** sha256 of the system line and the tool sentence. */
  hash?: string;
  /** sha256 of all three texts. */
  sessionHash?: string;
  /** How many never-send values were found and withheld. */
  withheld?: number;
}

/**
 * The resolver names the variable as `NAME=value`, which the supervisor mask
 * reads as an assignment of a `CONTINUOUS_*` variable and hides. The name and
 * the value are sent apart, and the value is still scanned for secrets.
 */
function nameAndValue(text: string): [string, string | undefined] {
  const prefix = `${DISCLOSURE_ENV}=`;
  if (!text.startsWith(prefix)) return [text, undefined];
  return [DISCLOSURE_ENV, text.slice(prefix.length)];
}

function disclosureOf(
  decision: ReturnType<typeof environmentDisclosureDecision>,
): EnvironmentStateSnapshot["disclosure"] {
  const [source, sourceValue] = nameAndValue(decision.source);
  const [ignored, ignoredValue] = nameAndValue(decision.ignored ?? "");
  return {
    mode: decision.mode,
    level: decision.level,
    source,
    // A recognised value: `legacy` or `off`, in whatever case it was set
    ...(sourceValue ? { sourceValue: sourceValue.toLowerCase() } : {}),
    ...(ignored ? { ignored, ignoredValue } : {}),
  };
}

export function getEnvironmentStateSnapshot(): EnvironmentStateSnapshot {
  const decision = environmentDisclosureDecision();
  const disclosure = disclosureOf(decision);
  if (decision.mode === "legacy") return { disclosure };
  const env = sessionEnvironment();
  const d = environmentReport(env);
  return {
    disclosure,
    surface: environmentSurface(),
    detail: env.detail,
    gathered: sessionEnvironmentGathered(),
    systemLine: d.systemLine,
    toolSentence: d.toolSentence,
    firstMessageBlock: d.firstMessageBlock,
    fields: d.fieldReport,
    hash: d.hash,
    sessionHash: d.sessionHash,
    withheld: d.withheld,
  };
}
