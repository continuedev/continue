import {
  localThinkingUnknown,
  modelSupportsReasoning,
  modelThinksByDefault,
  serverThinkingDefault,
} from "core/llm/autodetect";
import { thinkingOfFacts } from "core/llm/serverFacts";
import { useContext, useRef } from "react";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useWarmCacheNote } from "../../../hooks/useWarmCacheNote";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { selectModelUse } from "../../../redux/selectors/selectModelUse";
import {
  selectSelectedChatModel,
  updateConfig,
} from "../../../redux/slices/configSlice";
import { setHasReasoningEnabled } from "../../../redux/slices/sessionSlice";
import { setReasoningSetting } from "../../../redux/slices/uiSlice";
import { modelSettingLabel } from "../../../util/modeNotSet";
import { sessionReasoningAfterConfig } from "../../../util/sessionReasoning";
import {
  applyThinkingEffort,
  parseThinkingEffort,
  serverDefaultLabel,
  thinkingEffortsFor,
} from "../../../util/thinkingEffort";
import { ToolTip } from "../../gui/Tooltip";
import { useToolbarWidthTier } from "./widthTier";

/**
 * Thinking level for the current mode, next to the model. It writes
 * `modeModels.<use>.reasoningEffort` through `config/setModeModels`, the same
 * field the mode table writes, then clears the bulb's session override so
 * that field is what the next request sends. Hidden when this model has no
 * thinking setting (`modelSupportsReasoning`, the same check as the bulb),
 * except a local model nothing says thinks or not: its menu starts on
 * "Server default (unspecified)", which sends nothing, so the server's
 * template decides until Off or a level is chosen.
 */
export function ThinkingEffort() {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const model = useAppSelector(selectSelectedChatModel);
  const config = useAppSelector((s) => s.config.config);
  const modelUse = useAppSelector(selectModelUse);
  const hasReasoningEnabled = useAppSelector(
    (s) => s.session.hasReasoningEnabled,
  );
  const storedToggle = useAppSelector((s) =>
    model?.title ? s.ui.reasoningSettings[model.title] : undefined,
  );
  const tier = useToolbarWidthTier();
  const warmCacheNote = useWarmCacheNote();
  const requestSeq = useRef(0);

  if (
    !modelUse ||
    (!modelSupportsReasoning(model) && !localThinkingUnknown(model))
  ) {
    return null;
  }
  // The nested save handler does not keep the narrowing above.
  const use = modelUse;
  const serverDefault = serverThinkingDefault(model);
  const efforts = thinkingEffortsFor(thinkingOfFacts(model?.serverFacts));

  const value = config.modeModels?.[use]?.reasoningEffort ?? "";
  const tip =
    "Thinking effort for this mode" +
    (warmCacheNote ? `. ${warmCacheNote}` : "");

  async function onChange(raw: string) {
    const effort = parseThinkingEffort(raw);
    const applied = applyThinkingEffort(
      config.modeModels,
      use,
      effort,
      model?.title,
    );
    const previousConfig = config;
    const previousEnabled = hasReasoningEnabled;
    const previousStored = storedToggle;
    const seq = ++requestSeq.current;

    dispatch(
      updateConfig({
        ...config,
        modeModels: applied.modeModels,
      }),
    );
    if (model?.title) {
      dispatch(
        setReasoningSetting({ modelTitle: model.title, enabled: undefined }),
      );
    }
    const flag = sessionReasoningAfterConfig({
      supportsReasoning: modelSupportsReasoning(model),
      thinksByDefault: modelThinksByDefault(model),
      reasoningDisabledOnModel: model?.completionOptions?.reasoning === false,
      storedToggle: undefined,
      modeEffort: effort,
      serverDefault: serverDefault !== undefined,
    });
    dispatch(setHasReasoningEnabled(flag));

    let saved = false;
    try {
      const result = await ideMessenger.request(
        "config/setModeModels",
        applied.update,
      );
      saved = result.status === "success" && result.content.saved;
    } catch {
      saved = false;
    }
    if (seq !== requestSeq.current) return;
    if (saved) {
      dispatch(setHasReasoningEnabled(flag));
      return;
    }
    dispatch(updateConfig(previousConfig));
    dispatch(setHasReasoningEnabled(previousEnabled));
    if (model?.title) {
      dispatch(
        setReasoningSetting({
          modelTitle: model.title,
          enabled: previousStored,
        }),
      );
    }
  }

  return (
    <ToolTip nearPrompt place="top" content={tip}>
      <label className="flex shrink-0 items-center gap-0.5">
        <span className={tier === "wide" ? "text-description" : "sr-only"}>
          Thinking
        </span>
        <select
          aria-label="Thinking"
          data-testid="thinking-effort"
          value={value}
          onChange={(e) => void onChange(e.target.value)}
          className="h-6 cursor-pointer border-none bg-transparent py-0 pr-0 pl-0.5 [font-size:inherit] text-description"
        >
          {efforts.map((o) => (
            <option key={o.value || "default"} value={o.value}>
              {o.value === ""
                ? serverDefault !== undefined
                  ? serverDefaultLabel(serverDefault, tier === "narrow")
                  : modelSettingLabel(
                      model,
                      hasReasoningEnabled,
                      tier === "narrow",
                    )
                : o.label}
            </option>
          ))}
        </select>
      </label>
    </ToolTip>
  );
}
