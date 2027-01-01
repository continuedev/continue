import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  ComboSetting,
  EditorView,
  Key,
  VSBrowser,
  WebView,
  Workbench,
} from "vscode-extension-tester";

import { DEFAULT_TIMEOUT } from "../constants";
import { GUISelectors } from "../selectors/GUI.selectors";
import { SelectorUtils } from "../selectors/SelectorUtils";
import { TestUtils } from "../TestUtils";
import { GlobalActions } from "./Global.actions";
import {
  McpElicitationActions as Chat,
  McpElicitationEnv,
  waitFor,
} from "./McpElicitation.actions";

/** The mock model of test-continue/config.json and test-continue-yaml/config.yaml. */
export const ECHO_MODEL = "ENV ECHO LLM";
/** Where it writes each request it receives (Mock.ts, LOG_REQUEST). */
export const REQUEST_LOG = "env-e2e-requests.jsonl";
export const DETAIL_SETTING = "continuous.environment.detail";

/** One request as the mock model received it (core/llm/llms/Mock.ts). */
export interface LoggedRequest {
  n: number;
  messages: { role: string; content: unknown }[];
  tools: { name: string; description: string }[];
}

/** A message's text: a string, or the text parts of a list. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p.text === "string" ? p.text : ""))
      .join("\n");
  }
  return "";
}

/** Every string the model was given: the messages and the tool descriptions. */
export function allStrings(r: LoggedRequest): string[] {
  return [
    ...r.messages.map((m) => textOf(m.content)),
    ...r.tools.map((t) => `${t.name}: ${t.description}`),
  ];
}

export const systemText = (r: LoggedRequest) =>
  r.messages
    .filter((m) => m.role === "system")
    .map((m) => textOf(m.content))
    .join("\n");

export const userMessages = (r: LoggedRequest) =>
  r.messages.filter((m) => m.role === "user");

export function count(text: string, piece: string): number {
  return text.split(piece).length - 1;
}

/** The git values a test repository is given: none may reach the model. */
export const CANARY = {
  name: "Zz Canary Person",
  email: "zz-canary-7f3e@example.invalid",
  // Assembled here, so no token-shaped literal sits in the repository
  token: ["ghp", "Zq9CanaryToken", "7f3eAbCdEfGhIjKlMnOpQr"].join("_"),
  repoPath: "zz-canary-org/zz-canary-repo-91",
};

export const canaryOrigin = () =>
  `https://x-access-token:${CANARY.token}@github.com/${CANARY.repoPath}.git`;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
}

/** A git repository under `parent`, on `branch`, with the canary identity and origin. */
export function makeRepo(parent: string, name: string, branch: string): string {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", branch);
  git(dir, "config", "user.name", CANARY.name);
  git(dir, "config", "user.email", CANARY.email);
  git(dir, "remote", "add", "origin", canaryOrigin());
  fs.writeFileSync(path.join(dir, "notes.txt"), "e2e\n");
  return dir;
}

/**
 * What the renderer must never send, read in this process, which runs on the
 * machine of the extension host: the host name, the account and its home
 * folder, every non-internal interface address, and each test repository's
 * git identity and origin (with the token and the path on their own).
 */
export function withheldValues(
  repos: string[],
): { what: string; value: string }[] {
  const out: { what: string; value: string }[] = [];
  const add = (what: string, value: string | undefined) => {
    if (value && value.length >= 3) out.push({ what, value });
  };
  add("host name", os.hostname());
  add("account name", os.userInfo().username);
  add("home folder", os.homedir());
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (!a.internal) add(`address (${a.family})`, a.address);
    }
  }
  for (const repo of repos) {
    add("git user.name", git(repo, "config", "user.name"));
    add("git user.email", git(repo, "config", "user.email"));
    add("origin URL", git(repo, "remote", "get-url", "origin"));
  }
  add("origin token", CANARY.token);
  add("origin path", CANARY.repoPath);
  return out;
}

/** The withheld values found in a request, as "what: where" lines. */
export function leaks(
  r: LoggedRequest,
  withheld: { what: string; value: string }[],
): string[] {
  const found: string[] = [];
  const strings = allStrings(r);
  for (const w of withheld) {
    strings.forEach((s, i) => {
      const at = s.indexOf(w.value);
      if (at >= 0) {
        found.push(
          `${w.what} "${w.value}" in string ${i}: …${s.slice(Math.max(0, at - 60), at + w.value.length + 60)}…`,
        );
      }
    });
  }
  return found;
}

export class EnvironmentDisclosureActions {
  static logFile(): string {
    return path.join(McpElicitationEnv.globalDir(), REQUEST_LOG);
  }

  static clearLog() {
    fs.rmSync(EnvironmentDisclosureActions.logFile(), { force: true });
  }

  /**
   * The chat requests the mock received: the ones with tools (the session
   * title request, which the describer sends to the same model, has none).
   */
  static requests(): LoggedRequest[] {
    const file = EnvironmentDisclosureActions.logFile();
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as LoggedRequest)
      .filter((r) => r.tools.length > 0);
  }

  static async waitForRequests(n: number): Promise<LoggedRequest[]> {
    return waitFor(
      () => {
        const all = EnvironmentDisclosureActions.requests();
        return all.length >= n ? all : undefined;
      },
      `${n} chat request(s) in ${EnvironmentDisclosureActions.logFile()}`,
      DEFAULT_TIMEOUT.XL,
    );
  }

  /** Opens `folder` as the window's workspace (the window reloads). */
  static async openFolder(folder: string) {
    await VSBrowser.instance.openResources(folder);
    await GlobalActions.declineConfigTrust(DEFAULT_TIMEOUT.XS);
    await Chat.runCommand("Notifications: Clear All Notifications");
  }

  /** Sends `message` from the chat's main input (the last one on the page). */
  static async send(view: WebView, message: string) {
    const input = await TestUtils.waitForSuccess(async () => {
      const fields = await GUISelectors.getMessageInputFields(view);
      const last = fields.at(-1);
      if (!last) throw new Error("no input yet");
      return last;
    });
    await input.sendKeys(message);
    await input.sendKeys(Key.ENTER);
  }

  /** Opens the newest saved session from the history (sorted by date). */
  static async openNewestSession(): Promise<WebView> {
    await Chat.showChat();
    await Chat.runCommand("Continuous: View History");
    const view = await Chat.enterChat();
    await TestUtils.waitForSuccess(async () => {
      await (
        await SelectorUtils.getElementByDataTestId(
          view,
          "history-group-by-date",
        )
      ).click();
    }, DEFAULT_TIMEOUT.MD);
    await TestUtils.waitForSuccess(async () => {
      await (await GUISelectors.getNthHistoryTableRow(view, 0)).click();
    }, DEFAULT_TIMEOUT.MD);
    return view;
  }

  /** The `continuous.environment.detail` row of the VS Code settings UI. */
  static async detailSetting(): Promise<ComboSetting> {
    await VSBrowser.instance.driver.switchTo().defaultContent();
    const editor = await new Workbench().openSettings();
    return (await TestUtils.waitForSuccess(async () => {
      // Resolves undefined, rather than throwing, while the row is not there
      const setting = await editor.findSettingByID(DETAIL_SETTING);
      if (!setting) throw new Error(`no settings row for ${DETAIL_SETTING}`);
      return setting;
    }, DEFAULT_TIMEOUT.MD)) as ComboSetting;
  }

  static async closeEditors() {
    await VSBrowser.instance.driver.switchTo().defaultContent();
    await new EditorView().closeAllEditors();
  }

  /** The chat text, for a failed test's log. */
  static async chatText(): Promise<string> {
    try {
      await Chat.enterChat();
      return await Chat.pageText();
    } catch {
      return "(the chat frame could not be read)";
    } finally {
      await VSBrowser.instance.driver.switchTo().defaultContent();
    }
  }
}
