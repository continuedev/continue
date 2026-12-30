import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  ClipboardIcon,
  Cog6ToothIcon,
  KeyIcon,
} from "@heroicons/react/24/outline";
import { shortChatTitle } from "core/util/attention";
import { useShowSession } from "../../hooks/useShowSession";
import {
  selectRuntime,
  selectScopedRoot,
  withSession,
} from "../../redux/sessions/scope";
import { shownTitle } from "../../redux/sessions/sessionView";
import { latestToolCallEvidence } from "../../redux/thunks/toolCallEvidence";
import { useContext, useEffect, useMemo, useState } from "react";
import { useStore } from "react-redux";
import { useNavigate } from "react-router-dom";

import { parseContextOverflow } from "core/llm/contextOverflow";
import { parseMissingSecretNames } from "core/util/unresolvedSecrets";
import { GhostButton } from "../../components";
import { MissingSecretsPanel } from "../../components/config/MissingSecretsPanel";
import { useEditModel } from "../../components/mainInput/Lump/useEditBlock";
import { useMainEditor } from "../../components/mainInput/TipTapEditor";
import { OPEN_MODEL_SELECT_EVENT } from "../../components/modelSelection/ModelSelect";
import { useProviderSetupDialog } from "../../components/ProviderSetup/useProviderSetupDialog";
import ToggleDiv from "../../components/ToggleDiv";
import { useAuth } from "../../context/Auth";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { selectSelectedChatModel } from "../../redux/slices/configSlice";
import { setMainEditorContentTrigger } from "../../redux/slices/sessionSlice";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import { switchTo } from "../../redux/sessions/switch";
import type { RootState } from "../../redux/store";
import {
  inputHasText,
  retryFailedRequest,
  retryPlanFor,
} from "../../redux/thunks/retryFailedRequest";
import { analyzeError } from "../../util/errorAnalysis";
import { CONFIG_ROUTES } from "../../util/navigation";
import {
  describeRetries,
  describeTransientFailure,
  formatWait,
  MAX_AUTO_RETRY_SECONDS,
  localServerFailureText,
  transientFailure,
} from "../../util/transientFailure";

/**
 * The provider refused the request's credentials: a bad, expired or revoked
 * key or token. Bedrock says so in words rather than with a status code.
 */
const REFUSED_KEY =
  /make sure your API Key is valid|Bedrock rejected the API key|invalid api key|incorrect api key|invalid x-api-key|UnrecognizedClientException|security token included in the request is (invalid|expired)|ExpiredToken/i;

export function keyWasRefused(
  statusCode: number | undefined,
  message: string | undefined,
): boolean {
  return (
    statusCode === 401 || statusCode === 403 || REFUSED_KEY.test(message ?? "")
  );
}

interface StreamErrorProps {
  error: unknown;
  /** What was already tried, in a sentence (capacityRecovery.ts). */
  detail?: string;
  /** The session whose request failed. Absent: the one on screen. */
  sessionId?: string;
}

/**
 * Tries again by itself after a visible countdown, unless cancelled; then
 * nothing happens until the person chooses. While the machine is offline
 * (the webview's navigator.onLine; it knows about the network, not about the
 * server) it waits for the network to return and tries again then.
 */
function RetryCountdown({
  seconds,
  onRetry,
}: {
  seconds: number;
  onRetry: () => void;
}) {
  const [left, setLeft] = useState(seconds);
  const [cancelled, setCancelled] = useState(false);
  const [online, setOnline] = useState(
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  // Back online: try again straight away
  const [wasOffline, setWasOffline] = useState(!online);
  useEffect(() => {
    if (!online) setWasOffline(true);
    else if (wasOffline && !cancelled) onRetry();
  }, [online]);
  useEffect(() => {
    if (cancelled || !online) return;
    if (left <= 0) {
      onRetry();
      return;
    }
    const timer = setTimeout(() => setLeft((l) => l - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, cancelled, online]);
  if (cancelled) {
    return (
      <span className="text-description-muted" data-testid="retry-cancelled">
        Not trying again automatically.
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2" data-testid="retry-countdown">
      <span>
        {online
          ? `Trying again in ${formatWait(left)}.`
          : "This computer is offline. Trying again when the network is back."}
      </span>
      <GhostButton onClick={() => setCancelled(true)}>Cancel</GhostButton>
    </span>
  );
}

const StreamErrorDialog = ({ error, detail, sessionId }: StreamErrorProps) => {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const ideMessenger = useContext(IdeMessengerContext);
  // The session that failed, on screen or not: its model is the one named, and
  // its chat is the one the buttons act on
  const failedState = (s: RootState) =>
    selectScopedRoot(s, sessionId ?? s.session.id);
  const selectedModel = useAppSelector((s) =>
    selectSelectedChatModel(failedState(s)),
  );
  const isHidden = useAppSelector(
    (s) => !!sessionId && s.session.id !== sessionId,
  );
  const hiddenTitle = useAppSelector((s) => {
    if (!isHidden) return undefined;
    const runtime = selectRuntime(s, sessionId!);
    return shortChatTitle(
      (runtime && shownTitle(runtime)) ||
        s.session.allSessionMetadata.find((m) => m.sessionId === sessionId)
          ?.title ||
        "",
    );
  });
  const showSession = useShowSession();
  /** The chat that failed is still open here, but not on screen */
  const isParked = () =>
    isHidden && !!selectRuntime(store.getState(), sessionId!);
  // Before an action of the chat page: the chat that failed takes the screen.
  // One that was closed does not: the action is for the chat on screen
  const showFailed = async () => !isParked() || showSession(sessionId!);
  const { refreshProfiles } = useAuth();
  const { mainEditor } = useMainEditor();

  const {
    parsedError,
    statusCode,
    message,
    modelTitle,
    providerName,
    apiKeyUrl,
    helpUrl,
    customErrorMessage,
  } = useMemo(() => analyzeError(error, selectedModel), [error, selectedModel]);

  const handleRefreshProfiles = () => {
    void refreshProfiles("Clicked reload config from stream error dialog");
    dispatch(setShowDialog(false));
    dispatch(setDialogMessage(undefined));
  };

  const copyErrorToClipboard = () => {
    // A text-format parse failure carries the shapes of what was streamed
    const evidence = /^Invalid (tool name|begin arg line)/.test(message ?? "")
      ? latestToolCallEvidence()
      : undefined;
    void navigator.clipboard.writeText(
      evidence ? `${parsedError}\n\n${evidence}` : parsedError,
    );
  };

  const checkKeysButton = apiKeyUrl ? (
    <GhostButton
      className="flex items-center"
      onClick={() => ideMessenger.ide.openUrl(apiKeyUrl)}
    >
      <KeyIcon className="mr-1.5 h-3.5 w-3.5" />
      <span>Check API key</span>
    </GhostButton>
  ) : null;

  const handleEditModel = useEditModel();
  const navigate = useNavigate();
  const { openConnectionOf } = useProviderSetupDialog();

  // Replaces this dialog with the setup flow at the model's key and
  // endpoint; a model no connection lists is shown under Connections.
  const editConnectionButton = (
    <GhostButton
      className="flex items-center"
      onClick={() =>
        openConnectionOf(selectedModel?.title, "credentials", () => {
          dispatch(setShowDialog(false));
          dispatch(setDialogMessage(undefined));
          void navigate(CONFIG_ROUTES.PROVIDERS);
        })
      }
    >
      <KeyIcon className="mr-1.5 h-3.5 w-3.5" />
      <span>Edit connection</span>
    </GhostButton>
  );
  const keyRefused = keyWasRefused(statusCode, message);

  const configButton = (
    <GhostButton
      className="flex items-center"
      onClick={() => handleEditModel(selectedModel)}
    >
      <Cog6ToothIcon className="mr-1.5 h-3.5 w-3.5" />
      <span>View config</span>
    </GhostButton>
  );

  const closeDialog = () => {
    dispatch(setShowDialog(false));
    dispatch(setDialogMessage(undefined));
  };

  // Sends what failed again without rewriting the conversation
  // (retryFailedRequest): a failed new message is back in the input. The
  // session that failed may not be the one on screen. The input on screen is
  // not its input then: its message waits in its own state until it is shown.
  const resubmit = () => {
    const state = store.getState();
    const failedId = sessionId ?? state.session.id;
    const isShown = failedId === state.session.id;
    const failed = selectScopedRoot(state, failedId).session;
    const input = isShown
      ? mainEditor?.getJSON()
      : failed.mainEditorContentTrigger;
    const plan = retryPlanFor(failed.history, inputHasText(input));
    void dispatch(withSession(failedId, retryFailedRequest({ input })));
    if (plan.kind === "send-input") {
      if (isShown) {
        mainEditor?.commands.clearContent(false);
      } else if (!failed.isStreaming) {
        dispatch(
          withSession(failedId, (d) =>
            d(setMainEditorContentTrigger(undefined)),
          ),
        );
      }
    }
    closeDialog();
  };

  const resubmitButton = (
    <GhostButton className="flex items-center" onClick={resubmit}>
      <ArrowPathIcon className="mr-1.5 h-3.5 w-3.5" />
      <span>Resubmit last message</span>
    </GhostButton>
  );

  let errorContent = (
    <div className="mt-3 mb-1">
      <div className="m-0 p-0">
        <p className="m-0 mb-2 p-0">
          There was an error handling the response from{" "}
          {selectedModel?.title || "the model"}.
        </p>
        <p className="m-0 p-0">Please try to submit your message again.</p>
        <div className="mt-3">{resubmitButton}</div>
      </div>
    </div>
  );

  // The request was refused before it was sent because the key is a
  // `${{ secrets.* }}` reference with no value on this machine.
  const missingSecretNames = parseMissingSecretNames(message);
  if (missingSecretNames.length > 0) {
    errorContent = (
      <div className="flex flex-col gap-2" data-testid="missing-secret-error">
        <span>
          {`The key for ${selectedModel?.title ?? "this model"} is not set on this machine. Nothing was sent to ${providerName}.`}
        </span>
        <MissingSecretsPanel
          missing={missingSecretNames.map((secretName) => ({
            secretName,
            providers: selectedModel?.underlyingProviderName
              ? [selectedModel.underlyingProviderName]
              : [],
            modelNames: selectedModel?.title ? [selectedModel.title] : [],
          }))}
          onDone={() => {
            dispatch(setShowDialog(false));
            dispatch(setDialogMessage(undefined));
          }}
        />
      </div>
    );
  }

  // Display components for specific errors
  if (statusCode === 429) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>
          {`This might mean your ${modelTitle} usage has been rate limited
                by ${providerName}.`}
        </span>
        <div className="flex flex-row flex-wrap justify-start gap-3 py-4">
          {checkKeysButton}
          {configButton}
        </div>
      </div>
    );
  }

  if (statusCode === 404) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>Likely causes:</span>
        <ul className="m-0">
          <li>
            <span>Invalid</span>
            <code>apiBase</code>
            {selectedModel && (
              <>
                <span>{`: `}</span>
                <code>{selectedModel.apiBase}</code>
              </>
            )}
          </li>
          <li>
            <span>Model/deployment not found</span>
            {selectedModel && (
              <>
                <span>{` for: `}</span>
                <code>{selectedModel.model}</code>
              </>
            )}
          </li>
        </ul>
        <div>{configButton}</div>
      </div>
    );
  }

  if (statusCode === 401) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>{`It's possible that your API key is invalid.`}</span>
        <div className="flex flex-row flex-wrap gap-2">
          {editConnectionButton}
          {checkKeysButton}
          {configButton}
        </div>
      </div>
    );
  }

  if (statusCode === 403) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>{`Likely cause: not authorized to access the model deployment.`}</span>
        <div className="flex flex-row flex-wrap gap-2">
          {editConnectionButton}
          {checkKeysButton}
          {configButton}
        </div>
      </div>
    );
  }

  // Refused in words (Bedrock): sending it again would be refused again
  if (keyRefused && statusCode !== 401 && statusCode !== 403) {
    errorContent = (
      <div className="flex flex-col gap-2" data-testid="key-refused">
        <span>
          {`${providerName ?? "The provider"} refused the key or credentials of ${selectedModel?.title ?? "this model"}. Replace them under Edit connection, then send the message again.`}
        </span>
        <div className="flex flex-row flex-wrap gap-2">
          {editConnectionButton}
          {checkKeysButton}
          {configButton}
        </div>
      </div>
    );
  }

  if (
    message &&
    (message.toLowerCase().includes("overloaded") ||
      message.toLowerCase().includes("malformed json"))
  ) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>{`Most likely, the provider's server(s) are overloaded and streaming was interrupted. Try again later`}</span>
        {selectedModel ? (
          <span>
            {`Provider: `}
            <code>{selectedModel.underlyingProviderName}</code>
          </span>
        ) : null}
      </div>
    );
  }

  // The prompt was longer than the model takes. Our count is an estimate;
  // core has now learned how far off it was (contextOverflow.ts), so trying
  // again drops more of the oldest history and fits. Compacting would send
  // the same too-long conversation to be summarised, so it is not offered.
  const overflow = message ? parseContextOverflow(message) : undefined;
  if (overflow && !customErrorMessage) {
    const fmt = (n?: number) => (n ? n.toLocaleString() : undefined);
    const sizes =
      overflow.actualTokens && overflow.maxTokens
        ? ` (${fmt(overflow.actualTokens)} tokens; the limit is ${fmt(overflow.maxTokens)})`
        : "";
    errorContent = (
      <div className="flex flex-col gap-2" data-testid="context-overflow">
        <span>
          {`The conversation is too long for ${selectedModel?.title ?? "this model"}${sizes}.`}
        </span>
        <span className="text-description-muted">
          Trying again leaves out more of the oldest messages so it fits. A new
          session starts with an empty context. Your message is kept.
        </span>
        <span className="text-description-muted">
          The context length for this model can be raised or lowered under
          Models → Configure → Context & cost.
        </span>
        <div className="flex flex-row flex-wrap justify-start gap-3 py-2">
          <GhostButton className="flex items-center" onClick={resubmit}>
            <ArrowPathIcon className="mr-1.5 h-3.5 w-3.5" />
            <span>Try again</span>
          </GhostButton>
          <GhostButton
            className="flex items-center"
            onClick={async () => {
              closeDialog();
              // In place of the chat that failed, if it is still open, with
              // its mode and model
              if (!(await showFailed())) return;
              await dispatch(
                switchTo({
                  action: "newSession",
                  stopsUnasked: true,
                  save: false,
                  freshTab: true,
                }),
              );
            }}
          >
            <span>New session</span>
          </GhostButton>
        </div>
      </div>
    );
  }

  // A rate limit, an overloaded server or a lost connection: core already
  // retried it (and tried a model's other routes), so the person decides:
  // now, after a wait, or another model. The message is kept either way.
  const transient = transientFailure(statusCode, message);
  if (transient && !customErrorMessage) {
    const autoRetry = transient.waitSeconds <= MAX_AUTO_RETRY_SECONDS;
    errorContent = (
      <div className="flex flex-col gap-2" data-testid="transient-failure">
        <span>
          {(transient.kind === "connection" &&
            localServerFailureText(
              message,
              selectedModel && {
                provider:
                  selectedModel.underlyingProviderName ||
                  selectedModel.provider,
                apiBase: selectedModel.apiBase,
              },
            )) ||
            describeTransientFailure(
              transient,
              selectedModel?.title ?? "The model",
            )}
        </span>
        {describeRetries(transient) && (
          <span data-testid="transient-retries">
            {describeRetries(transient)}
          </span>
        )}
        <span className="text-description-muted">
          {transient.waitFromServer
            ? `The server asked to wait ${formatWait(transient.waitSeconds)}. `
            : ""}
          Your message is kept; nothing was lost.
        </span>
        {autoRetry && (
          <RetryCountdown seconds={transient.waitSeconds} onRetry={resubmit} />
        )}
        <div className="flex flex-row flex-wrap justify-start gap-3 py-2">
          <GhostButton className="flex items-center" onClick={resubmit}>
            <ArrowPathIcon className="mr-1.5 h-3.5 w-3.5" />
            <span>Try again now</span>
          </GhostButton>
          <GhostButton
            className="flex items-center"
            onClick={async () => {
              closeDialog();
              const wasHidden = isParked();
              if (!(await showFailed())) return;
              // The picker in the input toolbar, after the dialog has gone, and
              // after a chat that was not on screen has rendered and has the focus
              setTimeout(
                () => window.dispatchEvent(new Event(OPEN_MODEL_SELECT_EVENT)),
                wasHidden ? 100 : 0,
              );
            }}
          >
            <Cog6ToothIcon className="mr-1.5 h-3.5 w-3.5" />
            <span>Change model</span>
          </GhostButton>
          {transient.kind === "rate-limit" && checkKeysButton}
        </div>
      </div>
    );
  }

  // Custom error message from error analysis (e.g. invalid API key, insufficient balance)
  if (customErrorMessage) {
    errorContent = (
      <div className="flex flex-col gap-2">
        <span>{customErrorMessage}</span>
        <div className="flex flex-row flex-wrap justify-start gap-3 py-2">
          {helpUrl && (
            <GhostButton
              className="flex items-center"
              onClick={() => ideMessenger.ide.openUrl(helpUrl)}
            >
              <ArrowTopRightOnSquareIcon className="mr-1.5 h-3.5 w-3.5" />
              <span>View help documentation</span>
            </GhostButton>
          )}
          {keyRefused && editConnectionButton}
          {apiKeyUrl && (
            <GhostButton
              className="flex items-center"
              onClick={() => ideMessenger.ide.openUrl(apiKeyUrl)}
            >
              <KeyIcon className="mr-1.5 h-3.5 w-3.5" />
              <span>Check API key</span>
            </GhostButton>
          )}
          {configButton}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 px-3 pt-3 pb-3">
      {/* Concise error title */}
      <h3 className="m-0 p-0 text-lg font-medium text-error">
        Error handling model response
      </h3>

      {isHidden && (
        <span data-testid="stream-error-session">
          {`This happened in the chat “${hiddenTitle}”, which is not on screen.`}
        </span>
      )}

      {errorContent}

      {detail && (
        <span className="text-description" data-testid="stream-error-detail">
          {detail}
        </span>
      )}

      {/* Expandable technical details using ToggleDiv */}
      {message && (
        <div className="mb-2">
          <ToggleDiv
            title="View error output"
            testId="error-output-toggle"
            defaultOpen
          >
            <div className="flex flex-col gap-0 rounded-xs">
              <code className="block max-h-48 overflow-y-auto p-3 font-mono text-xs text-editor-foreground">
                {parsedError}
              </code>

              <div className="flex flex-row items-center justify-end gap-2 p-2">
                <GhostButton
                  onClick={copyErrorToClipboard}
                  className="flex items-center"
                >
                  <ClipboardIcon className="mr-1.5 h-3.5 w-3.5" />
                  <span>Copy output</span>
                </GhostButton>

                <GhostButton
                  onClick={() => {
                    ideMessenger.post("toggleDevTools", undefined);
                  }}
                  className="flex items-center"
                >
                  <ArrowTopRightOnSquareIcon className="mr-1.5 h-4 w-4" />
                  <span className="text-xs">View Logs</span>
                </GhostButton>
              </div>
            </div>
          </ToggleDiv>
        </div>
      )}
    </div>
  );
};

export default StreamErrorDialog;
