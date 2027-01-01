import fs from "fs";

import type { ChatMessage, Session, SessionEnvironment } from "core/index.js";
import {
  readUserEnvironmentDetail,
  resolveDisclosure,
  type DetailSetting,
  type DisclosureDecision,
} from "core/util/environmentDetail.js";
import {
  isDateNotice,
  placeEnvironment,
  withNotices,
  withTrailingText,
  type EnvironmentNotice,
} from "core/util/environmentMessages.js";
import {
  CONTEXT_CLOSE,
  ENVIRONMENT_BLOCK_OPEN as BLOCK_OPEN,
  renderEnvironment,
  type EnvironmentDisclosure,
  type EnvironmentSnapshot,
  type Surface,
} from "core/util/environmentPrompt.js";
import { checkResumedEnvironment } from "core/util/environmentResume.js";
import {
  baseSnapshot,
  gatherSessionEnvironment,
  isEnvironmentSnapshot,
  localDayOf,
  type SessionGatherInput,
} from "core/util/environmentSnapshot.js";
import { isSummaryMessage } from "core/util/summaryMessage.js";
import type { ChatCompletionMessageParam } from "openai/resources.mjs";

import {
  noteRunningCommands,
  resetCommandsMemory,
} from "./environmentCommands.js";
import {
  legacyEnvironmentContextBlock,
  resetLegacyEnvironmentContextBlock,
} from "./environmentLegacy.js";
import { getCurrentSession } from "./session.js";
import { userTurnsIn } from "./stream/checkpoint.js";

/**
 * What the CLI tells the model about this machine and folder, from one
 * snapshot per session (core/util/environmentSnapshot.ts) rendered by the one
 * renderer (core/util/environmentPrompt.ts):
 *
 * - `systemLine` in the system message: the platform and a pointer to the
 *   block, the same in every folder;
 * - `toolSentence` in the Bash tool: the shell, the same in every folder;
 * - `firstMessageBlock` on the first user message: the date, the masked
 *   working folder and the git facts at the start, fenced and capped.
 *
 * The snapshot is gathered once, asynchronously (git calls stop after 2 s),
 * and saved with the session, so a resumed session keeps its bytes. The
 * system line and the tool sentence need no git, so they are the session's
 * bytes even before the gather finishes.
 */

export const ENVIRONMENT_BLOCK_OPEN = BLOCK_OPEN;
export const ENVIRONMENT_BLOCK_CLOSE = CONTEXT_CLOSE;

/** The three strings a request carries. */
export interface EnvironmentStrings {
  systemLine: string;
  toolSentence: string;
  firstMessageBlock: string;
}

/**
 * When running on Windows, but inside WSL, shell commands need to run using
 * the WSL environment.
 */
export function isRunningInWsl(): boolean {
  // WSL only applies when platform reports as Linux
  if (process.platform !== "linux") {
    return false;
  }

  if (process.env.WSL_DISTRO_NAME) {
    return true;
  }

  // Check /proc/version for Microsoft/WSL indicators
  try {
    const procVersion = fs.readFileSync("/proc/version", "utf8").toLowerCase();
    return procVersion.includes("microsoft") || procVersion.includes("wsl");
  } catch {
    return false;
  }
}

let surface: Surface = "cli";
let detailSetting: DetailSetting | undefined;
let inherited: EnvironmentStrings | undefined;
let cached: { sessionId?: string; env: SessionEnvironment } | undefined;
let pending:
  { sessionId?: string; promise: Promise<SessionEnvironment> } | undefined;
/** The snapshot without git, kept while nothing is gathered. */
let ungathered: { key: string; env: SessionEnvironment } | undefined;
let rendered:
  | { snapshot: EnvironmentSnapshot; key: string; d: EnvironmentDisclosure }
  | undefined;

/** `cli` by default; headless, serve and ACP render the same bytes. */
export function setEnvironmentSurface(next: Surface): void {
  surface = next;
}

export function environmentSurface(): Surface {
  return surface;
}

/** `--env-detail`: the level (or `off`) for sessions started from now on. */
export function setEnvironmentDetail(detail: DetailSetting | undefined): void {
  detailSetting = detail;
}

/**
 * Which environment texts are in force and the setting that chose them
 * (core/util/environmentDetail.ts): `CONTINUOUS_ENV_DISCLOSURE=legacy` first,
 * then `--env-detail`, `environment.detail` in the person's own config.yaml,
 * else `standard`. An assistant's config may only lower it; `off` is the
 * lowest level and turns the disclosure off.
 */
export function environmentDisclosureDecision(): DisclosureDecision {
  return resolveDisclosure(
    {
      flag: detailSetting,
      user: readUserEnvironmentDetail(),
      lowerOnly: [assistantDetail],
    },
    { lowerOnly: ["environment.detail in the loaded assistant config"] },
  );
}

/**
 * The rollback switch is on: the prompts carry the environment texts from
 * before the disclosure (./environmentLegacy.ts) and nothing is gathered.
 */
export function environmentLegacy(): boolean {
  return environmentDisclosureDecision().mode === "legacy";
}

/** The level the renderer uses for a new session. */
export function environmentDetail() {
  return environmentDisclosureDecision().detail;
}

let assistantDetail: DetailSetting | undefined;

/** `environment.detail` of the loaded assistant config: it may only lower the level. */
export function setAssistantEnvironmentDetail(
  detail: DetailSetting | undefined,
) {
  assistantDetail = detail;
}

function currentSession(): Session | undefined {
  try {
    return getCurrentSession();
  } catch {
    return undefined;
  }
}

function gatherInput(): SessionGatherInput {
  return {
    cwd: process.cwd(),
    hostWsl: process.platform === "linux" ? isRunningInWsl() : undefined,
  };
}

function savedOf(session: Session | undefined): SessionEnvironment | undefined {
  const saved = session?.environment;
  return saved && isEnvironmentSnapshot(saved.snapshot) ? saved : undefined;
}

/**
 * The session's environment: the saved one, the one gathered for this
 * session, or, until the gather has finished, a snapshot without git (its
 * system line and tool sentence are the same bytes). That last one is read
 * from the machine once per session, folder, level and day, not per call.
 */
export function sessionEnvironment(): SessionEnvironment {
  const session = currentSession();
  const saved = savedOf(session);
  if (saved) return saved;
  if (cached && cached.sessionId === session?.sessionId) return cached.env;
  const detail = environmentDetail();
  const id = session?.sessionId;
  const key = [id, process.cwd(), detail, localDayOf()].join("\0");
  if (ungathered?.key !== key) {
    const snapshot = baseSnapshot(gatherInput());
    ungathered = { key, env: { snapshot, detail } };
  }
  return ungathered.env;
}

/**
 * Whether `sessionEnvironment()` is the gathered snapshot (saved with the
 * session or gathered for it) and not yet the one without git.
 */
export function sessionEnvironmentGathered(): boolean {
  const session = currentSession();
  if (savedOf(session)) return true;
  return !!cached && cached.sessionId === session?.sessionId;
}

/**
 * Gathers the session's snapshot once and saves it on the session. A resumed
 * session's saved snapshot is reused as it is. With the disclosure off nothing
 * is gathered and there is none.
 */
export async function ensureSessionEnvironment(): Promise<
  SessionEnvironment | undefined
> {
  if (environmentLegacy()) return undefined;
  const session = currentSession();
  const saved = savedOf(session);
  if (saved) return saved;
  const id = session?.sessionId;
  if (!cached || cached.sessionId !== id) {
    if (!pending || pending.sessionId !== id) {
      const detail = environmentDetail();
      pending = {
        sessionId: id,
        promise: gatherSessionEnvironment(gatherInput()).then((snapshot) => ({
          snapshot,
          detail,
        })),
      };
    }
    const env = await pending.promise;
    cached = { sessionId: id, env };
  }
  if (session && !session.environment) session.environment = cached.env;
  return cached.env;
}

/** The rendered disclosure for the session (or the parent's, for a subagent). */
export function environmentDisclosure(
  env: SessionEnvironment = sessionEnvironment(),
): EnvironmentStrings {
  if (inherited) return inherited;
  return environmentReport(env);
}

/** The whole rendering for one snapshot: the three strings and the field report. */
export function environmentReport(
  env: SessionEnvironment = sessionEnvironment(),
): EnvironmentDisclosure {
  const key = `${surface}\0${env.detail}`;
  if (rendered && rendered.snapshot === env.snapshot && rendered.key === key) {
    return rendered.d;
  }
  const d = renderEnvironment(env.snapshot, { surface, detail: env.detail });
  rendered = { snapshot: env.snapshot, key, d };
  return d;
}

/**
 * A subagent tells its model what the parent told its own: the same three
 * strings, not a new gather, so the subagent can read the parent's cached
 * prefix (ENV17). `undefined` goes back to the session's own.
 */
export function inheritEnvironment(
  strings: EnvironmentStrings | undefined,
): void {
  inherited = strings
    ? {
        systemLine: strings.systemLine,
        toolSentence: strings.toolSentence,
        firstMessageBlock: strings.firstMessageBlock,
      }
    : undefined;
}

/** The strings a subagent run is carrying, if one is running. */
export function inheritedEnvironment(): EnvironmentStrings | undefined {
  return inherited;
}

/** The block for the first user message of this session. */
export function environmentContextBlock(): string {
  if (environmentLegacy()) return legacyEnvironmentContextBlock();
  return environmentDisclosure().firstMessageBlock;
}

/** Forget everything, so the next request gathers again. For tests. */
export function resetEnvironmentContextBlock(): void {
  cached = undefined;
  pending = undefined;
  ungathered = undefined;
  rendered = undefined;
  resumeChecked = undefined;
  resetCommandsMemory();
  resetLegacyEnvironmentContextBlock();
  inherited = undefined;
  detailSetting = undefined;
  assistantDetail = undefined;
  surface = "cli";
}

/**
 * The request's messages with the environment block appended to the first
 * user message. Nothing is written back to the history: the block is added at
 * request time, like the task list block, and built from the session's saved
 * snapshot, so a resumed session carries the bytes it started with. Messages
 * without a user message are returned as they are.
 *
 * Notices are numbered by the person's turns in the whole history; the
 * request's first user turn is `userTurnBase` (sentHistory.ts). A compaction
 * summary that opens the request is not a turn of the person's: it carries
 * the change notices and the last date notice of the turns before the
 * request, which are not sent, and so does the first message of a Loop run.
 */
export function withEnvironmentBlock(
  messages: ChatCompletionMessageParam[],
  environmentBlock: string = environmentContextBlock(),
  notices: readonly EnvironmentNotice[] = environmentNotices(),
  userTurnBase = 0,
): ChatCompletionMessageParam[] {
  const withBlock = withFirstBlock(messages, environmentBlock);
  if (notices.length === 0 || withBlock === messages) return withBlock;
  const first = messages.find((m) => m.role === "user");
  const placed = noticesFromTurn(
    notices,
    userTurnBase,
    isSummaryMessage(first as ChatMessage | undefined),
  );
  // Each date notice stays on the user message it was first added to
  return placeEnvironment(
    withBlock,
    (m) => m.role === "user",
    (m, add) =>
      ({
        ...m,
        content: withTrailingText(m.content, add.notices.join("\n\n")),
      }) as ChatCompletionMessageParam,
    undefined,
    placed,
  );
}

/**
 * The notices renumbered for a request whose first user turn is `base`, the
 * first message a summary when `summaryFirst`. A change notice and the last
 * date notice before `base` go on the first message; an editor or commands
 * notice of a turn not sent is told again when it still holds.
 */
export function noticesFromTurn(
  notices: readonly EnvironmentNotice[],
  base: number,
  summaryFirst: boolean,
): EnvironmentNotice[] {
  const shift = summaryFirst ? 1 : 0;
  if (base === 0 && shift === 0) return [...notices];
  const earlier = notices.filter((n) => n.userTurn < base);
  const lastDate = earlier.filter(isDateNotice).at(-1);
  return notices.flatMap((n) => {
    if (n.userTurn >= base)
      return [{ ...n, userTurn: n.userTurn - base + shift }];
    return n.kind === "change" || n === lastDate ? [{ ...n, userTurn: 0 }] : [];
  });
}

/** The notices this session has sent, each on its user message. */
export function environmentNotices(): readonly EnvironmentNotice[] {
  if (environmentLegacy()) return [];
  return savedOf(currentSession())?.notices ?? [];
}

/**
 * Records the notices of this request on the newest of its `userTurns` user
 * messages: a pending change notice (another folder or shell on resume) and a
 * date notice when the person's local day has moved on since the session
 * started (or since the last one). They are saved with the session, so later
 * requests carry them on the same message and earlier bytes never change
 * (ENV32, ENV33).
 */
export function noteEnvironmentNotices(
  userTurns: number,
  today: string = localDayOf(),
): void {
  const env = savedOf(currentSession());
  if (!env) return;
  const before = env.notices ?? [];
  const next = withNotices(
    env.snapshot,
    before,
    userTurns,
    today,
    env.pendingUpdate,
  );
  if (next.notices !== before) env.notices = [...next.notices];
  if (next.placedChange) delete env.pendingUpdate;
}

/** The date notice alone: `noteEnvironmentNotices` under its first name. */
export const noteDateRollover = noteEnvironmentNotices;

let resumeChecked: string | undefined;

/**
 * Once per session and folder in this process: whether the session goes on
 * in another folder or with another terminal shell than it was told about
 * (a resume elsewhere, or a changed setting). The saved first bytes stay; the
 * folder and git facts are read again for the folder now, and a change
 * notice waits for the next user message (core/util/environmentResume.ts).
 */
async function checkResume(): Promise<void> {
  const session = currentSession();
  const env = savedOf(session);
  if (!session || !env) return;
  const key = `${session.sessionId}\0${process.cwd()}`;
  if (resumeChecked === key) return;
  resumeChecked = key;
  const check = await checkResumedEnvironment(env, {
    cwd: process.cwd(),
    hostWsl: process.platform === "linux" ? isRunningInWsl() : undefined,
    surface,
  });
  if (check.changed) session.environment = check.environment;
}

/**
 * Before a request: the session's snapshot, gathered once (async, git calls
 * stop after 2 s) and saved with the session; whether a resumed session goes
 * on elsewhere; then, for a turn (not a compaction, which is one-shot), its
 * notices. With the disclosure off, nothing.
 */
export async function prepareRequestEnvironment(
  history: readonly {
    message: { role: string };
    conversationSummary?: string;
  }[],
  isCompacting: boolean,
  /** The person's turns before `history` (sentHistory.ts). */
  userTurnBase = 0,
): Promise<void> {
  if (!(await ensureSessionEnvironment())) return;
  await checkResume();
  if (isCompacting) return;
  noteEnvironmentNotices(userTurnBase + userTurnsIn(history));
  // The background jobs still running, on a message the person typed; a
  // subagent tells its model only what the parent told its own
  const session = currentSession();
  const env = savedOf(session);
  if (env && !inherited) {
    noteRunningCommands(env, history, {
      sessionId: session?.sessionId,
      surface,
      userTurnBase,
    });
  }
}

function withFirstBlock(
  messages: ChatCompletionMessageParam[],
  environmentBlock: string,
): ChatCompletionMessageParam[] {
  const index = messages.findIndex((m) => m.role === "user");
  if (index === -1) return messages;
  const first = messages[index];
  const content = first.content;
  let appended: ChatCompletionMessageParam;
  if (typeof content === "string") {
    appended = {
      ...first,
      content: content ? `${content}\n\n${environmentBlock}` : environmentBlock,
    };
  } else if (Array.isArray(content)) {
    appended = {
      ...first,
      content: [...content, { type: "text", text: environmentBlock }],
    } as ChatCompletionMessageParam;
  } else {
    return messages;
  }
  return [...messages.slice(0, index), appended, ...messages.slice(index + 1)];
}
