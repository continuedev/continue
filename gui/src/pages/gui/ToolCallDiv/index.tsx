import { ArrowRightIcon } from "@heroicons/react/24/outline";
import { ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { MessageTime } from "../../../components/StepContainer/MessageTime";
import {
  KeptOpenScope,
  useKeptOpenState,
} from "../../../hooks/useKeptOpenState";
import { useThrottledValue } from "../../../hooks/useThrottledValue";
import { useAppSelector } from "../../../redux/hooks";
import { RootState } from "../../../redux/store";
import { CopyEvidenceButton } from "./CopyEvidenceButton";
import FunctionSpecificToolCallDiv from "./FunctionSpecificToolCallDiv";
import { GroupedToolCallHeader } from "./GroupedToolCallHeader";
import { McpAppRenderer } from "./MCPAppRenderer";
import { PlanCard } from "./PlanCard";
import { RecoveredBadge } from "./RecoveredBadge";
import { SimpleToolCallUI } from "./SimpleToolCallUI";
import { SubagentCard } from "./SubagentCard";
import { ToolCallArguments } from "./ToolCallArguments";
import { SubagentClock } from "./SubagentClock";
import { ToolCallDisplay } from "./ToolCallDisplay";
import {
  ToolCallRunningTime,
  ToolCallStreamProgress,
} from "./ToolCallStreamProgress";
import { getIconByName, getStatusIcon } from "./utils";

/**
 * While a call's arguments stream, the card is redrawn at most this often: a
 * file being written grows twenty times a second, and drawing all of it each
 * time (highlighted, as markdown) is the slow part of a long call.
 */
export const STREAMING_CARD_UPDATE_MS = 400;

interface ToolCallDivProps {
  toolCallStates: ToolCallState[];
  historyIndex: number;
}

export function ToolCallDiv({
  toolCallStates: liveStates,
  historyIndex,
}: ToolCallDivProps) {
  const [open, setOpen] = useKeptOpenState("tool-group", true);
  const availableTools = useAppSelector(
    (state: RootState) => state.config.config.tools,
  );
  const toolCallStates = useThrottledValue(
    liveStates,
    STREAMING_CARD_UPDATE_MS,
    !!liveStates?.some((call) => call.status === "generating"),
  );

  if (!toolCallStates?.length) return null;

  const isStreamingComplete = toolCallStates.every(
    (toolCall) => toolCall.status !== "generating",
  );

  const shouldShowGroupedUI = toolCallStates.length > 1 && isStreamingComplete;
  const activeCalls = toolCallStates.filter(
    (call) => call.status !== "canceled",
  );
  const pendingCalls = toolCallStates.filter((call) => call.status !== "done");

  const renderToolCall = (toolCallState: ToolCallState) => {
    const tool = availableTools.find(
      (tool) => toolCallState.toolCall.function?.name === tool.function.name,
    );
    const functionName = toolCallState.toolCall.function?.name;
    if (functionName === BuiltInToolNames.Subagent) {
      return <SubagentCard toolCallState={toolCallState} />;
    }
    const icon =
      functionName && tool?.toolCallIcon
        ? getIconByName(tool.toolCallIcon)
        : undefined;

    if (toolCallState.mcpUiState) {
      return (
        <ToolCallDisplay
          icon={getStatusIcon(toolCallState.status)}
          tool={tool}
          toolCallState={toolCallState}
          historyIndex={historyIndex}
        >
          <McpAppRenderer toolCallState={toolCallState} />
        </ToolCallDisplay>
      );
    }

    // A failed or cancelled plan shows like any other tool call, with its error.
    if (
      functionName === BuiltInToolNames.PresentPlan &&
      toolCallState.status !== "errored" &&
      toolCallState.status !== "canceled"
    ) {
      return (
        <PlanCard toolCallState={toolCallState} historyIndex={historyIndex} />
      );
    }

    if (icon) {
      return (
        <SimpleToolCallUI
          tool={tool}
          toolCallState={toolCallState}
          icon={toolCallState.status === "generated" ? ArrowRightIcon : icon}
          historyIndex={historyIndex}
        />
      );
    }

    // Trying this out while it's an experimental feature
    // Obviously missing the truncate and args buttons
    // All the info from args is displayed here
    // But we'd need a nicer place to put the truncate button and the X icon when tool call fails
    if (
      functionName === BuiltInToolNames.SingleFindAndReplace ||
      functionName === BuiltInToolNames.MultiEdit ||
      functionName === BuiltInToolNames.RunTerminalCommand
    ) {
      return (
        <div className="flex flex-col px-1">
          <FunctionSpecificToolCallDiv
            toolCallState={toolCallState}
            historyIndex={historyIndex}
          />
        </div>
      );
    }

    return (
      <ToolCallDisplay
        icon={getStatusIcon(toolCallState.status)}
        tool={tool}
        toolCallState={toolCallState}
        historyIndex={historyIndex}
      >
        <FunctionSpecificToolCallDiv
          toolCallState={toolCallState}
          historyIndex={historyIndex}
        />
      </ToolCallDisplay>
    );
  };

  // When the call ran and for how long, beside it (nothing for a call that
  // never ran, or from a session saved before times were kept)
  const timed = (toolCallState: ToolCallState) => (
    <>
      {timedCard(toolCallState)}
      <RecoveredBadge recoveries={toolCallState.recoveries} />
      {/* Under every card, in every state: what the call was sent with */}
      <ToolCallArguments toolCallState={toolCallState} />
      {toolCallState.evidence && (
        <CopyEvidenceButton evidence={toolCallState.evidence} />
      )}
    </>
  );
  const timedCard = (toolCallState: ToolCallState) => {
    const { startedAt, endedAt } = toolCallState;
    if (toolCallState.status === "generating") {
      return (
        <>
          {renderToolCall(toolCallState)}
          <ToolCallStreamProgress toolCallState={toolCallState} />
        </>
      );
    }
    if (startedAt === undefined) return renderToolCall(toolCallState);
    return (
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">{renderToolCall(toolCallState)}</div>
        <MessageTime
          at={startedAt}
          durationMs={endedAt === undefined ? undefined : endedAt - startedAt}
          className="pt-1"
        />
        {toolCallState.toolCall.function?.name === BuiltInToolNames.Subagent ? (
          // The run's clock and its last activity, in the column beside the time
          <SubagentClock toolCallState={toolCallState} className="pt-1" />
        ) : (
          toolCallState.status === "calling" && (
            <ToolCallRunningTime toolCallState={toolCallState} />
          )
        )}
      </div>
    );
  };

  if (shouldShowGroupedUI) {
    return (
      <div className="rounded-lg border border-border px-4 py-3 pb-0">
        <GroupedToolCallHeader
          toolCallStates={toolCallStates}
          activeCalls={pendingCalls.length > 0 ? pendingCalls : activeCalls}
          open={open}
          onToggle={() => setOpen(!open)}
        />
        <div
          className={`overflow-y-auto transition-all duration-300 ease-in-out ${
            open ? "max-h-[50vh] opacity-100" : "max-h-0 opacity-0"
          }`}
        >
          {toolCallStates.map((toolCallState) => (
            <div className="py-1 pl-6" key={toolCallState.toolCallId}>
              <KeptOpenScope id={toolCallState.toolCallId}>
                {timed(toolCallState)}
              </KeptOpenScope>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return toolCallStates.map((toolCallState) => (
    <div className="py-1" key={toolCallState.toolCallId}>
      <KeptOpenScope id={toolCallState.toolCallId}>
        {timed(toolCallState)}
      </KeptOpenScope>
    </div>
  ));
}
