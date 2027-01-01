import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { pinToShown } from "../../redux/thunks/sendSessionInput";
import Anser, { AnserJsonEntry } from "anser";
import { ToolCallState } from "core";
import { maskCommandForDisplay } from "core/tools/permissions/displayMask";
import { builtinIsOn } from "core/tools/permissions/policy";
import { escapeCarriageReturn } from "escape-carriage";
import { type JSX, useContext, useMemo, useState } from "react";
import styled, { keyframes } from "styled-components";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useKeptOpenState } from "../../hooks/useKeptOpenState";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { updateToolCallOutput } from "../../redux/slices/sessionSlice";
import { moveTerminalProcessToBackground } from "../../redux/thunks/moveTerminalProcessToBackground";
import {
  backgroundedDisplayStatus,
  stoppedBackgroundOutput,
  useLiveBackgroundedProcess,
} from "../../util/backgroundedTerminals";
import { getFontSize } from "../../util";
import { CopyButton } from "../StyledMarkdownPreview/StepContainerPreToolbar/CopyButton";
import { RunInTerminalButton } from "../StyledMarkdownPreview/StepContainerPreToolbar/RunInTerminalButton";
import { ButtonContent, SpoilerButton } from "../ui/SpoilerButton";
import { commandMeterText, type CommandOutputStats } from "./commandMeter";
import { terminalStatusType, type TerminalStatusType } from "./terminalStatus";

const blinkCursor = keyframes`
  0%, 50% { opacity: 1; }
  51%, 100% { opacity: 0; }
`;

const BlinkingCursor = styled.span`
  &::after {
    content: "█";
    animation: ${blinkCursor} 1s infinite;
    color: var(--foreground);
  }
`;

const AnsiSpan = styled.span<{
  bg?: string;
  fg?: string;
  decoration?: string;
}>`
  ${({ bg }) => bg && `background-color: rgb(${bg});`}
  ${({ fg }) => fg && `color: rgb(${fg});`}
  ${({ decoration }) => {
    switch (decoration) {
      case "bold":
        return "font-weight: bold;";
      case "dim":
        return "opacity: 0.5;";
      case "italic":
        return "font-style: italic;";
      case "hidden":
        return "visibility: hidden;";
      case "strikethrough":
        return "text-decoration: line-through;";
      case "underline":
        return "text-decoration: underline;";
      case "blink":
        return "text-decoration: blink;";
      default:
        return "";
    }
  }}
`;

const AnsiLink = styled.a`
  color: var(--link);
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`;

const StyledTerminalContainer = styled.div<{
  fontSize?: number;
}>`
  background-color: var(--background);
  font-family:
    ui-sans-serif,
    system-ui,
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    Roboto,
    "Helvetica Neue",
    Arial,
    "Noto Sans",
    sans-serif;
  font-size: ${(props) => props.fontSize || getFontSize()}px;
  color: var(--foreground);
  line-height: 1.5;

  > *:last-child {
    margin-bottom: 0;
  }
`;

const TerminalContent = styled.div`
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 8px;
    margin: 0;
  }

  code {
    span.line:empty {
      display: none;
    }
    word-wrap: break-word;
    border-radius: 0.5rem;
    background-color: var(--editor-background);
    font-size: ${getFontSize() - 2}px;
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono",
      Menlo, monospace;
  }

  code:not(pre > code) {
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono",
      Menlo, monospace;
    color: var(--input-placeholder);
  }
`;

function ansiToJSON(
  input: string,
  use_classes: boolean = false,
): AnserJsonEntry[] {
  input = escapeCarriageReturn(fixBackspace(input));
  return Anser.ansiToJson(input, {
    json: true,
    remove_empty: true,
    use_classes,
  });
}

function createClass(bundle: AnserJsonEntry): string | null {
  let classNames: string = "";

  if (bundle.bg) {
    classNames += `${bundle.bg}-bg `;
  }
  if (bundle.fg) {
    classNames += `${bundle.fg}-fg `;
  }
  if (bundle.decoration) {
    classNames += `ansi-${bundle.decoration} `;
  }

  if (classNames === "") {
    return null;
  }

  classNames = classNames.substring(0, classNames.length - 1);
  return classNames;
}

function convertBundleIntoReact(
  linkify: boolean,
  useClasses: boolean,
  bundle: AnserJsonEntry,
  key: number,
): JSX.Element {
  const className = useClasses ? createClass(bundle) : null;
  const decorationProp = bundle.decoration
    ? String(bundle.decoration)
    : undefined;

  if (!linkify) {
    return (
      <AnsiSpan
        key={key}
        className={className || undefined}
        bg={useClasses ? undefined : bundle.bg}
        fg={useClasses ? undefined : bundle.fg}
        decoration={decorationProp}
      >
        {bundle.content}
      </AnsiSpan>
    );
  }

  const content: React.ReactNode[] = [];
  const linkRegex = /(\s|^)(https?:\/\/[^\s]+|www\.[^\s]+\.[^\s]{2,})/g;

  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(bundle.content)) !== null) {
    const [, pre, url] = match;

    const startIndex = match.index + pre.length;
    if (startIndex > index) {
      content.push(bundle.content.substring(index, startIndex));
    }

    const href = url.startsWith("www.") ? `http://${url}` : url;

    content.push(
      <AnsiLink key={index} href={href} target="_blank">
        {url}
      </AnsiLink>,
    );

    index = linkRegex.lastIndex;
  }

  if (index < bundle.content.length) {
    content.push(bundle.content.substring(index));
  }

  return (
    <AnsiSpan
      key={key}
      className={className || undefined}
      bg={useClasses ? undefined : bundle.bg}
      fg={useClasses ? undefined : bundle.fg}
      decoration={decorationProp}
    >
      {content}
    </AnsiSpan>
  );
}

function fixBackspace(txt: string) {
  let tmp = txt;
  do {
    txt = tmp;
    tmp = txt.replace(/[^\n]\x08/gm, "");
  } while (tmp.length < txt.length);
  return txt;
}

/** Keep the full command; give `&&`, `|`, and `;` a place to wrap. */
function CommandText({ command }: { command: string }) {
  const parts = command.split(/(\s(?:&&|\|\||\||;)\s)/);
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {/^\s(?:&&|\|\||\||;)\s$/.test(part) ? <wbr /> : null}
        </span>
      ))}
    </>
  );
}

function CommandMeta({ rows }: { rows: { label: string; value: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <dl
      className="m-0 flex min-w-0 flex-col gap-0.5 px-2 pb-1 text-description"
      data-testid="terminal-command-meta"
      style={{ fontSize: `${getFontSize() - 2}px` }}
    >
      {rows.map((row) => (
        <div key={row.label} className="flex min-w-0 flex-wrap gap-x-1.5">
          <dt className="shrink-0">{row.label}:</dt>
          <dd className="m-0 min-w-0 font-mono break-all whitespace-pre-wrap text-foreground">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AnsiRenderer({
  children,
  linkify = false,
}: {
  children?: string;
  linkify?: boolean;
}) {
  const ansiContent = ansiToJSON(children ?? "", false).map((bundle, i) =>
    convertBundleIntoReact(linkify, false, bundle, i),
  );

  return <>{ansiContent}</>;
}

interface StatusIconProps {
  status: TerminalStatusType;
}

function StatusIcon({ status }: StatusIconProps) {
  const getStatusColor = () => {
    switch (status) {
      case "running":
        return "bg-success";
      case "completed":
        return "bg-success";
      case "background":
        return "bg-accent";
      case "exited":
        return "bg-warning";
      case "failed":
        return "bg-error";
      default:
        return "bg-success";
    }
  };

  return (
    <span
      className={`mr-2 h-2 w-2 rounded-full ${getStatusColor()} ${
        status === "running" ? "animate-pulse" : ""
      }`}
    />
  );
}

interface IndicatorOnlyProps {
  hiddenLinesCount: number;
  isExpanded: boolean;
  onToggle: () => void;
}

function IndicatorOnly({
  hiddenLinesCount,
  isExpanded,
  onToggle,
}: IndicatorOnlyProps) {
  return (
    <div className="flex justify-center">
      <SpoilerButton onClick={onToggle}>
        <ButtonContent>
          <span>
            {isExpanded ? "Collapse" : `+${hiddenLinesCount} more lines`}
          </span>
          <ChevronDownIcon
            className={`h-3 w-3 ${isExpanded ? "rotate-180" : ""}`}
          />
        </ButtonContent>
      </SpoilerButton>
    </div>
  );
}

interface CollapsibleOutputContainerProps {
  limitedContent: string;
  fullContent: string;
  isExpanded: boolean;
  onToggle: () => void;
}

function CollapsibleOutputContainer({
  limitedContent,
  fullContent,
  isExpanded,
  onToggle,
}: CollapsibleOutputContainerProps) {
  return (
    <div className="relative">
      {/* Gradient overlay when collapsed */}
      {!isExpanded && (
        <div className="pointer-events-none absolute top-0 right-0 left-0 z-[5] h-[100px] rounded-t-md bg-gradient-to-b from-editor to-transparent" />
      )}

      <div onClick={onToggle} className="cursor-pointer">
        <div>
          <AnsiRenderer linkify>
            {isExpanded ? fullContent : limitedContent}
          </AnsiRenderer>
        </div>
      </div>
    </div>
  );
}

interface UnifiedTerminalCommandProps {
  command: string;
  output?: string;
  /**
   * The output with its terminal escape sequences (colours), for drawing.
   * `output` is the same text without them, and is what is copied.
   */
  displayOutput?: string;
  status?: TerminalStatusType;
  statusMessage?: string;
  toolCallState?: ToolCallState;
  toolCallId?: string;
  displayLines?: number;
  /** The numbers core sends with the output, and where its full output is. */
  commandOutput?: CommandOutputStats;
  cwd?: string;
  background?: boolean;
  /** Other arguments of the call, already masked, shown under the command. */
  extraArgs?: { label: string; value: string }[];
}

export function UnifiedTerminalCommand({
  command: rawCommand,
  output: rawOutput = "",
  displayOutput,
  status = "completed",
  statusMessage = "",
  toolCallState,
  toolCallId,
  displayLines = 15,
  commandOutput,
  cwd,
  background,
  extraArgs,
}: UnifiedTerminalCommandProps) {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  // What is shown and copied is masked (the value of a secret variable
  // assignment or a credential-shaped string); "run in terminal" keeps the
  // real command, because it is an action and not a display.
  // Only a command still arriving hides from an open quote to its end
  const arriving = toolCallState?.status === "generating";
  // Masked again when the person changes what the masker may hide
  const showWhole = useAppSelector((s) =>
    builtinIsOn(s.ui.policyExtras?.builtin, "show-whole-command"),
  );
  const command = useMemo(
    () => maskCommandForDisplay(rawCommand, { open: arriving }),
    [rawCommand, arriving, showWhole],
  );
  const output = useMemo(
    () => maskCommandForDisplay(rawOutput),
    [rawOutput, showWhole],
  );
  // What is drawn: the coloured text, when there is some and nothing in the
  // output needed hiding. Masking works on the text, and a secret split by an
  // escape sequence could get past it in the coloured copy, so once the plain
  // text had something masked, the masked plain text is what is shown.
  const shown = useMemo(
    () =>
      displayOutput !== undefined && output === rawOutput
        ? maskCommandForDisplay(displayOutput)
        : output,
    [displayOutput, output, rawOutput, showWhole],
  );
  const [isExpanded, setIsExpanded] = useKeptOpenState("terminal", true);
  const [outputExpanded, setOutputExpanded] = useKeptOpenState(
    "terminal-output",
    false,
  );
  const [stoppedBackground, setStoppedBackground] = useState(false);

  // Determine running state
  const isRunning = toolCallState?.status === "calling" || status === "running";
  const watchingBackground = status === "background" && !stoppedBackground;
  const isBackgrounded = useLiveBackgroundedProcess(
    toolCallId,
    toolCallState,
    watchingBackground,
  );
  // The stored result still says the command is in the background after it
  // exits; once the poll says it is gone, the line should match that.
  const shownStatusMessage =
    watchingBackground && Boolean(toolCallId)
      ? backgroundedDisplayStatus(statusMessage, isBackgrounded)
      : statusMessage;
  const hasOutput = output.length > 0;
  const meter = commandMeterText(commandOutput, isRunning || isBackgrounded);

  // Process terminal content for line limiting
  const processedTerminalContent = useMemo(() => {
    if (!shown) {
      return {
        fullContent: "",
        limitedContent: "",
        totalLines: 0,
        isLimited: false,
        hiddenLinesCount: 0,
      };
    }

    const lines = shown.split("\n");
    const totalLines = lines.length;

    if (totalLines > displayLines) {
      const lastLines = lines.slice(-displayLines);
      return {
        fullContent: shown,
        limitedContent: lastLines.join("\n"),
        totalLines,
        isLimited: true,
        hiddenLinesCount: totalLines - displayLines,
      };
    }

    return {
      fullContent: shown,
      limitedContent: shown,
      totalLines,
      isLimited: false,
      hiddenLinesCount: 0,
    };
  }, [shown, displayLines]);

  // Determine status type
  const statusType = terminalStatusType(shownStatusMessage, status, isRunning);

  const handleMoveToBackground = () => {
    if (toolCallId) {
      void dispatch(
        pinToShown(
          moveTerminalProcessToBackground({
            toolCallId,
          }),
        ),
      );
    }
  };

  const handleStopBackground = () => {
    if (!toolCallId) return;
    setStoppedBackground(true);
    void ideMessenger.request("process/killTerminalProcess", { toolCallId });
    if (toolCallState) {
      dispatch(
        updateToolCallOutput({
          toolCallId,
          contextItems: stoppedBackgroundOutput(toolCallState),
        }),
      );
    }
  };

  // Create combined content for copying (command + output)
  const copyContent = useMemo(() => {
    let content = command;
    if (hasOutput) {
      content += `\n\n${output}`;
    }
    return content;
  }, [command, output, hasOutput]);

  const metaRows = useMemo(() => {
    const rows: { label: string; value: string }[] = [];
    if (commandOutput?.id) {
      rows.push({
        label: "Command id",
        value: maskCommandForDisplay(commandOutput.id),
      });
    }
    if (cwd) {
      rows.push({
        label: "Working directory",
        value: maskCommandForDisplay(cwd),
      });
    }
    if (background) {
      rows.push({ label: "Runs", value: "in the background" });
    }
    if (extraArgs) {
      for (const row of extraArgs) {
        if (row.label && row.value) rows.push(row);
      }
    }
    return rows;
  }, [commandOutput?.id, cwd, background, extraArgs]);

  return (
    <StyledTerminalContainer
      fontSize={getFontSize()}
      className="mx-2 mb-4"
      data-testid="terminal-container"
    >
      <div className="!my-2 flex min-w-0 flex-col rounded-default bg-editor outline outline-1 outline-command-border">
        {/* Toolbar */}
        <div
          className={`find-widget-skip sticky -top-2 z-10 m-0 flex items-center justify-between gap-3 bg-editor px-1.5 py-1 ${
            isExpanded
              ? "rounded-t-default border-b border-command-border"
              : "rounded-default"
          }`}
          style={{ fontSize: `${getFontSize() - 2}px` }}
        >
          <div
            className={`flex min-w-0 flex-1 flex-row ${
              isExpanded ? "items-center" : "items-start"
            }`}
          >
            <ChevronDownIcon
              onClick={() => setIsExpanded(!isExpanded)}
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer text-description hover:brightness-125 ${
                isExpanded ? "rotate-0" : "-rotate-90"
              }`}
            />
            <span
              className={`ml-2 min-w-0 font-mono text-description select-none ${
                isExpanded ? "truncate" : "break-words whitespace-pre-wrap"
              }`}
              data-testid="terminal-command-header"
              title={isExpanded ? undefined : command}
            >
              {isExpanded ? "Terminal" : command}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {!isRunning && (
              <div className="hidden items-center gap-2.5 xs:flex">
                <CopyButton text={copyContent} />
                <RunInTerminalButton command={rawCommand} />
              </div>
            )}
          </div>
        </div>

        {!isExpanded && <CommandMeta rows={metaRows} />}

        {/* Content */}
        {isExpanded && (
          <TerminalContent>
            <pre className="bg-editor">
              <code>
                <div
                  className="pb-2 break-words whitespace-pre-wrap text-terminal"
                  data-testid="terminal-command"
                >
                  <span className="text-description select-none">$ </span>
                  <CommandText command={command} />
                </div>
                <CommandMeta rows={metaRows} />

                {/* Running state with cursor */}
                {isRunning && !hasOutput && (
                  <div className="mt-1 flex items-center gap-1">
                    <BlinkingCursor />
                  </div>
                )}

                {/* Output with optional collapsible functionality */}
                {hasOutput && (
                  <div className="mt-1">
                    {/* Expand/Collapse indicator positioned between command and output */}
                    {processedTerminalContent.isLimited && (
                      <IndicatorOnly
                        hiddenLinesCount={
                          processedTerminalContent.hiddenLinesCount
                        }
                        isExpanded={outputExpanded}
                        onToggle={() => setOutputExpanded(!outputExpanded)}
                      />
                    )}

                    <div className="pt-2">
                      {processedTerminalContent.isLimited ? (
                        <CollapsibleOutputContainer
                          limitedContent={
                            processedTerminalContent.limitedContent
                          }
                          fullContent={processedTerminalContent.fullContent}
                          isExpanded={outputExpanded}
                          onToggle={() => setOutputExpanded(!outputExpanded)}
                        />
                      ) : (
                        <div>
                          <AnsiRenderer linkify>
                            {processedTerminalContent.fullContent}
                          </AnsiRenderer>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </code>
            </pre>
          </TerminalContent>
        )}

        {/* Status information */}
        {(shownStatusMessage || isRunning || isBackgrounded || meter) && (
          <div
            className="flex items-center px-2 pt-2 pb-2 text-xs text-description"
            style={{
              borderTop:
                "1px solid var(--vscode-commandCenter-inactiveBorder, #555555)",
            }}
          >
            <StatusIcon status={statusType} />
            {isRunning ? "Running" : shownStatusMessage}
            {meter && (
              <span className="ml-3" data-testid="terminal-meter">
                {meter}
              </span>
            )}
            {commandOutput?.outputUri && (
              <a
                href="#"
                data-testid="terminal-open-full-output"
                onClick={(e) => {
                  e.preventDefault();
                  ideMessenger.post("openFile", {
                    path: commandOutput.outputUri!,
                  });
                }}
                className="ml-3 cursor-pointer text-xs text-link no-underline hover:underline"
              >
                Open full output
              </a>
            )}
            {isRunning && toolCallId && (
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  handleMoveToBackground();
                }}
                className="ml-3 cursor-pointer text-xs text-link no-underline hover:underline"
              >
                Move to background
              </a>
            )}
            {isBackgrounded && toolCallId && (
              <button
                type="button"
                data-testid="terminal-stop-background"
                onClick={(e) => {
                  e.preventDefault();
                  handleStopBackground();
                }}
                className="ml-3 cursor-pointer rounded border border-solid border-command-border bg-transparent px-2 py-0.5 text-xs font-medium text-foreground hover:brightness-125"
              >
                Stop
              </button>
            )}
          </div>
        )}
      </div>
    </StyledTerminalContainer>
  );
}
