import {
  SharedConfigSchema,
  modifyAnyConfigWithSharedConfig,
} from "core/config/sharedConfig";
import {
  DEDUP_FILE_READS_DEFAULT,
  NOTIFY_ON_APPROVAL_DEFAULT,
  NOTIFY_WHEN_WAITING_DEFAULT,
  SESSION_LOG_STORAGE_DEFAULT,
  SHOW_MESSAGE_TIMES_DEFAULT,
} from "core/util/constants";
import { DEFAULT_AUTOCOMPLETE_OPTS } from "core/util/parameters";
import {
  SESSION_SWITCH_DEFAULT,
  SESSION_SWITCH_OPTIONS,
  isSessionSwitch,
  resolveSessionSwitch,
} from "core/util/sessionSwitch";
import {
  THINKING_DISPLAY_DEFAULT,
  THINKING_DISPLAY_OPTIONS,
  isThinkingDisplay,
  resolveThinkingDisplay,
} from "core/util/thinkingDisplay";
import { useContext, useEffect, useState } from "react";
import { Card, Fold, Toggle, useFontSize } from "../../../components/ui";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { updateConfig } from "../../../redux/slices/configSlice";
import { setLocalStorage } from "../../../util/localStorage";
import { ConfigHeader } from "../components/ConfigHeader";
import { UserSetting } from "../components/UserSetting";
import {
  IndexingSettingsSection,
  indexingSummary,
} from "./IndexingSettingsSection";

export function UserSettingsSection() {
  /////// User settings section //////
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const config = useAppSelector((state) => state.config.config);

  const [showExperimental, setShowExperimental] = useState(false);

  function handleUpdate(sharedConfig: SharedConfigSchema) {
    // Optimistic update
    const updatedConfig = modifyAnyConfigWithSharedConfig(config, sharedConfig);
    dispatch(updateConfig(updatedConfig));
    // IMPORTANT no need for model role updates (separate logic for selected model roles)
    // simply because this function won't be used to update model roles

    // Actual update to core which propagates back with config update event
    ideMessenger.post("config/updateSharedConfig", sharedConfig);
  }

  // Disable autocomplete
  const disableAutocompleteInFiles = (
    config.tabAutocompleteOptions?.disableInFiles ?? []
  ).join(", ");
  const [formDisableAutocomplete, setFormDisableAutocomplete] = useState(
    disableAutocompleteInFiles,
  );

  useEffect(() => {
    // Necessary so that reformatted/trimmed values don't cause dirty state
    setFormDisableAutocomplete(disableAutocompleteInFiles);
  }, [disableAutocompleteInFiles]);

  // Workspace prompts
  const promptPath = config.experimental?.promptPath || "";

  // TODO defaults are in multiple places, should be consolidated and probably not explicit here
  const showSessionTabs = config.ui?.showSessionTabs ?? false;
  const continueAfterToolRejection =
    config.ui?.continueAfterToolRejection ?? false;
  const nudgeLeakedToolCalls = config.ui?.nudgeLeakedToolCalls ?? true;
  const wakeOnBackgroundCommandEnd =
    config.ui?.wakeOnBackgroundCommandEnd ?? false;
  const dedupFileReads = config.ui?.dedupFileReads ?? DEDUP_FILE_READS_DEFAULT;
  const sessionLogStorage =
    config.ui?.sessionLogStorage ?? SESSION_LOG_STORAGE_DEFAULT;
  const codeWrap = config.ui?.codeWrap ?? false;
  const showChatScrollbar = config.ui?.showChatScrollbar ?? false;
  const sessionsOnSwitch = resolveSessionSwitch(config.ui);
  const thinkingDisplay = resolveThinkingDisplay(config.ui);
  const showMessageTimes =
    config.ui?.showMessageTimes ?? SHOW_MESSAGE_TIMES_DEFAULT;
  const notifyOnApproval =
    config.ui?.notifyOnApproval ?? NOTIFY_ON_APPROVAL_DEFAULT;
  const notifyWhenWaiting =
    config.ui?.notifyWhenWaiting ?? NOTIFY_WHEN_WAITING_DEFAULT;
  const inlineMath = config.ui?.inlineMath ?? true;
  const readResponseTTS = config.experimental?.readResponseTTS ?? false;
  const displayRawMarkdown = config.ui?.displayRawMarkdown ?? false;
  const disableSessionTitles = config.disableSessionTitles ?? false;
  const useCurrentFileAsContext =
    config.experimental?.useCurrentFileAsContext ?? false;
  const enableExperimentalTools =
    config.experimental?.enableExperimentalTools ?? false;
  const onlyUseSystemMessageTools =
    config.experimental?.onlyUseSystemMessageTools ?? false;
  const codebaseToolCallingOnly =
    config.experimental?.codebaseToolCallingOnly ?? false;
  const enableAutoApproval = config.experimental?.enableAutoApproval ?? false;
  const allowAnonymousTelemetry = config.allowAnonymousTelemetry ?? true;

  // Unset values show what autocomplete actually uses (core's defaults); the
  // debounce fallback here used to say 250 ms while core waited 350 ms
  const useAutocompleteMultilineCompletions =
    config.tabAutocompleteOptions?.multilineCompletions ??
    DEFAULT_AUTOCOMPLETE_OPTS.multilineCompletions;
  const modelTimeout =
    config.tabAutocompleteOptions?.modelTimeout ??
    DEFAULT_AUTOCOMPLETE_OPTS.modelTimeout;
  const debounceDelay =
    config.tabAutocompleteOptions?.debounceDelay ??
    DEFAULT_AUTOCOMPLETE_OPTS.debounceDelay;
  const fontSize = useFontSize();

  const cancelChangeDisableAutocomplete = () => {
    setFormDisableAutocomplete(disableAutocompleteInFiles);
  };
  const handleDisableAutocompleteSubmit = () => {
    handleUpdate({
      disableAutocompleteInFiles: formDisableAutocomplete
        .split(",")
        .map((val) => val.trim())
        .filter((val) => !!val),
    });
  };

  const disableTelemetryToggle = false;

  return (
    <div>
      <div className="flex flex-col">
        <ConfigHeader title="General" />
        <div className="space-y-6">
          {/* Chat Interface Settings */}
          <div>
            <ConfigHeader title="Chat" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="toggle"
                  title="Show Session Tabs"
                  description="Displays tabs above the chat as an alternative way to organize and access your sessions. Default: off. Tabs also show by themselves while two or more chats are open, for example one that runs in the background."
                  value={showSessionTabs}
                  onChange={(value) => handleUpdate({ showSessionTabs: value })}
                />
                <UserSetting
                  type="select"
                  title="When You Switch Chats"
                  wide
                  description={
                    <>
                      What happens to the chat you leave when you open another
                      one or start a new one. A chat in Edit mode is always
                      stopped.
                      {SESSION_SWITCH_OPTIONS.map((option) => (
                        <span key={option.value} className="block">
                          {option.label}
                          {option.value === SESSION_SWITCH_DEFAULT &&
                            " (the default)"}
                          : {option.description}
                        </span>
                      ))}
                    </>
                  }
                  value={sessionsOnSwitch}
                  onChange={(value) => {
                    if (!isSessionSwitch(value)) return;
                    handleUpdate({ sessionsOnSwitch: value });
                  }}
                  options={SESSION_SWITCH_OPTIONS.map((option) => ({
                    value: option.value,
                    label:
                      option.value === SESSION_SWITCH_DEFAULT
                        ? `${option.label} (default)`
                        : option.label,
                  }))}
                />
                <UserSetting
                  type="toggle"
                  title="Wrap Codeblocks"
                  description="Wraps long lines in code blocks instead of showing horizontal scroll."
                  value={codeWrap}
                  onChange={(value) => handleUpdate({ codeWrap: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Show Chat Scrollbar"
                  description="Enables a scrollbar in the chat window."
                  value={showChatScrollbar}
                  onChange={(value) =>
                    handleUpdate({ showChatScrollbar: value })
                  }
                />
                <UserSetting
                  type="select"
                  title="Thinking Display"
                  wide
                  description={`Live, then fold (the default): the thinking streams open with its newest lines in view, stays open while it is the latest thought, and folds to one line, "Thought for 4.2s" and its first words, once the next thought or your next message replaces it. Always folded: one line from the start. Always expanded: it stays open. Opening or closing a block yourself wins for that block.`}
                  value={thinkingDisplay}
                  onChange={(value) => {
                    if (!isThinkingDisplay(value)) return;
                    // The boolean keeps older versions and cn in step
                    handleUpdate({
                      thinkingDisplay: value,
                      keepThinkingExpanded: value === "expanded",
                    });
                  }}
                  options={THINKING_DISPLAY_OPTIONS.map((option) => ({
                    value: option.value,
                    label:
                      option.value === THINKING_DISPLAY_DEFAULT
                        ? `${option.label} (default)`
                        : option.label,
                  }))}
                />
                <UserSetting
                  type="toggle"
                  title="Show Message Times"
                  description="Shows when each message and tool call happened, and how long a tool call ran; hover for the full date. Default: on. Off hides them; they are still saved with the session and are never sent to the model."
                  value={showMessageTimes}
                  onChange={(value) =>
                    handleUpdate({ showMessageTimes: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Notify When Approval Is Needed"
                  description="Shows a notice in the IDE, naming only the tool, when the assistant waits for your approval while the chat panel is hidden. When a chat that is not on screen waits for you, the notice names that chat instead. Default: on. Off: no notice."
                  value={notifyOnApproval}
                  onChange={(value) =>
                    handleUpdate({ notifyOnApproval: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Notify When Waiting For You"
                  description="Shows a notification in the editor, never naming the command or file, when an approval, a question or a loop has waited 30 seconds while the chat is hidden or the window is not focused, and when a long turn or a loop ends while you are away. It replaces the notice above. Default: Off."
                  value={notifyWhenWaiting}
                  onChange={(value) =>
                    handleUpdate({ notifyWhenWaiting: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Inline Maths With Dollar Signs"
                  description="Shows $x^2$ in a reply as a formula. Prices and shell variables such as $5 or $HOME stay text. Off: only \(x^2\) and $$x^2$$ become formulas."
                  value={inlineMath}
                  onChange={(value) => handleUpdate({ inlineMath: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Text-to-Speech Output"
                  description="Reads LLM responses aloud with TTS."
                  value={readResponseTTS}
                  onChange={(value) => handleUpdate({ readResponseTTS: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Enable Session Titles"
                  description="Generates summary titles for each chat session after the first message, using the current Chat model."
                  value={!disableSessionTitles}
                  onChange={(value) =>
                    handleUpdate({ disableSessionTitles: !value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Format Markdown"
                  description="If off, shows responses as raw text."
                  value={!displayRawMarkdown}
                  onChange={(value) =>
                    handleUpdate({ displayRawMarkdown: !value })
                  }
                />
              </div>
            </Card>
          </div>

          {/* Appearance Settings */}
          <div>
            <ConfigHeader title="Appearance" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="number"
                  title="Font Size"
                  description="Specifies base font size for UI elements."
                  value={fontSize}
                  onChange={(val) => {
                    setLocalStorage("fontSize", val);
                    handleUpdate({ fontSize: val });
                  }}
                  min={7}
                  max={50}
                />
              </div>
            </Card>
          </div>

          {/* Autocomplete Settings */}
          <div>
            <ConfigHeader title="Autocomplete" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="select"
                  title="Multiline Autocompletions"
                  description="Controls multiline completions for autocomplete."
                  value={useAutocompleteMultilineCompletions}
                  onChange={(value) =>
                    handleUpdate({
                      useAutocompleteMultilineCompletions: value as
                        "auto" | "always" | "never",
                    })
                  }
                  options={[
                    { label: "Auto", value: "auto" },
                    { label: "Always", value: "always" },
                    { label: "Never", value: "never" },
                  ]}
                />
                <UserSetting
                  type="number"
                  title="Autocomplete Timeout (ms)"
                  description="Maximum time in milliseconds for autocomplete request/retrieval."
                  value={modelTimeout}
                  onChange={(val) => handleUpdate({ modelTimeout: val })}
                  min={100}
                  max={5000}
                />
                <UserSetting
                  type="number"
                  title="Autocomplete Debounce (ms)"
                  description="Minimum time in milliseconds to trigger an autocomplete request after a change."
                  value={debounceDelay}
                  onChange={(val) => handleUpdate({ debounceDelay: val })}
                  min={0}
                  max={2500}
                />
                <UserSetting
                  type="input"
                  title="Disable autocomplete in files"
                  description="List of comma-separated glob pattern to disable autocomplete in matching files."
                  placeholder="**/*.(txt,md)"
                  value={formDisableAutocomplete}
                  onChange={setFormDisableAutocomplete}
                  onSubmit={handleDisableAutocompleteSubmit}
                  onCancel={cancelChangeDisableAutocomplete}
                  isDirty={
                    formDisableAutocomplete !== disableAutocompleteInFiles
                  }
                  isValid={formDisableAutocomplete.trim() !== ""}
                />
              </div>
            </Card>
          </div>

          {/* Experimental Settings */}
          <div>
            <ConfigHeader title="Experimental" variant="sm" />
            <Card>
              <Toggle
                isOpen={showExperimental}
                onToggle={() => setShowExperimental(!showExperimental)}
                title="Show Experimental Settings"
              >
                <div className="flex flex-col gap-x-1 gap-y-4">
                  <UserSetting
                    type="toggle"
                    title="Add Current File by Default"
                    description=" the currently open file is added as context in every new conversation."
                    value={useCurrentFileAsContext}
                    onChange={(value) =>
                      handleUpdate({ useCurrentFileAsContext: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Enable experimental tools"
                    description=" enables access to experimental tools that are still in development."
                    value={enableExperimentalTools}
                    onChange={(value) =>
                      handleUpdate({ enableExperimentalTools: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Only use system message tools"
                    description=" Continuous will not attempt to use native tool calling and will only use system message tools."
                    value={onlyUseSystemMessageTools}
                    onChange={(value) =>
                      handleUpdate({ onlyUseSystemMessageTools: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="@Codebase: use tool calling only"
                    description=" @codebase context provider will only use tool calling for code retrieval."
                    value={codebaseToolCallingOnly}
                    onChange={(value) =>
                      handleUpdate({ codebaseToolCallingOnly: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Auto approval with a reviewer model"
                    description=" lets a reviewer model approve or refuse tool calls your rules do not decide. Needs a model with roles: [reviewer]. Your messages and tool calls are sent to that model's provider."
                    value={enableAutoApproval}
                    onChange={(value) =>
                      handleUpdate({ enableAutoApproval: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Stream after tool rejection"
                    description=" streaming will continue after the tool call is rejected."
                    value={continueAfterToolRejection}
                    onChange={(value) =>
                      handleUpdate({ continueAfterToolRejection: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Ask again when a tool call is typed as text"
                    description=" if the model writes a tool call as plain text so nothing runs, ask it once to make the call properly. At most once per turn and 5 per chat; nothing in the text is run."
                    value={nudgeLeakedToolCalls}
                    onChange={(value) =>
                      handleUpdate({ nudgeLeakedToolCalls: value })
                    }
                  />
                  <UserSetting
                    type="select"
                    title="When a background command ends and the agent is idle"
                    description=" the agent started a command that keeps running, and it ended while no turn was running. Either way you see a line in the chat; this decides what the agent does."
                    value={wakeOnBackgroundCommandEnd ? "on" : "off"}
                    onChange={(value) =>
                      handleUpdate({
                        wakeOnBackgroundCommandEnd: value === "on",
                      })
                    }
                    options={[
                      {
                        label: "Off: the agent is told at your next message",
                        value: "off",
                      },
                      {
                        label: "On: the agent is woken to react",
                        value: "on",
                      },
                    ]}
                  />
                  <UserSetting
                    type="toggle"
                    title="Point to a file already in the chat instead of reading it again"
                    description={` when the agent reads a file the chat already holds unchanged, the result says where that copy is instead of repeating it; if the file changed, it gets only the changes. Reading the same file again right after gets the full text. Default: ${DEDUP_FILE_READS_DEFAULT ? "on" : "off"}.`}
                    value={dedupFileReads}
                    onChange={(value) =>
                      handleUpdate({ dedupFileReads: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Save chats as an append-only log"
                    description="On: each save adds only what changed, large tool outputs and images are stored once, and a turn is saved while it runs, so a crash keeps it for Resume. Off: each save rewrites the whole chat file."
                    value={sessionLogStorage}
                    onChange={(value) =>
                      handleUpdate({ sessionLogStorage: value })
                    }
                  />
                </div>
              </Toggle>
            </Card>
          </div>

          {/* What the Indexing tab held */}
          <Fold
            id="index"
            title="Codebase index and docs"
            mark="deprecated"
            summary={indexingSummary(config)}
          >
            <IndexingSettingsSection />
          </Fold>
        </div>
      </div>
    </div>
  );
}
