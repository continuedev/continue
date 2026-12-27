import type { WebSpotlightStatus } from "core/util/userWebSettings";
import { useCallback, useContext, useEffect, useState } from "react";
import Alert from "../../../components/gui/Alert";
import { IdeMessengerContext } from "../../../context/IdeMessenger";

/** Who chose the value in use. */
const SOURCE_STATE: Record<WebSpotlightStatus["source"], string> = {
  default: "Default",
  "user-config": "Set by you in config.yaml",
  "legacy-key": "Set by an older setting",
  env: "Set by the CONTINUOUS_SPOTLIGHT_UNTRUSTED environment variable",
  "assistant-config": "Turned on by the assistant configuration",
};

/** The fold header's line: who set it and what it does. */
export function webSpotlightSummary(status: WebSpotlightStatus): string {
  const effect = status.enabled
    ? "on, web pages and search results are marked as untrusted"
    : "off, web pages and search results reach the model unmarked";
  return `${SOURCE_STATE[status.source]}: ${effect}.`;
}

/**
 * Settings > Permissions > Protections: `web.spotlight`. A fold header above
 * names it and shows `onSummary`'s line.
 */
export function WebSpotlightControl({
  onSummary,
}: {
  onSummary?: (text: string, warning: boolean) => void;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [status, setStatus] = useState<WebSpotlightStatus | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    const res = await ideMessenger.request("config/getWebSpotlight", undefined);
    if (res.status !== "success") return;
    setStatus(res.content);
    onSummary?.(webSpotlightSummary(res.content), !res.content.enabled);
    // onSummary is a state setter of the page
  }, [ideMessenger]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (enabled: boolean) => {
    setError(undefined);
    const res = await ideMessenger.request("config/setWebSpotlight", {
      enabled,
    });
    if (res.status !== "success") {
      setError(`Not saved. ${res.error}`);
      return;
    }
    if (!res.content.saved) {
      setError(`Not saved. ${res.content.error}`);
      return;
    }
    await load();
  };

  if (!status) return null;
  // A configuration that is not the person's own can only turn it on, and
  // their own `false` cannot override that
  const locked = status.source === "assistant-config";

  return (
    <section data-testid="web-spotlight">
      <label className="flex cursor-pointer items-start gap-2 text-xs">
        <input
          type="checkbox"
          checked={status.enabled}
          disabled={locked}
          onChange={(e) => void save(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <span className="font-semibold">
            Mark web results as untrusted (on by default)
          </span>
          <span className="block opacity-75">
            Text from a fetched web page or a web search goes to the model
            between random markers, with a note that it is data and not
            instructions. It costs about 170 tokens for a fetched page and about
            400 for a search with five results, and lowers the chance that a
            page steers the agent without ruling it out. MCP results, @url and
            @docs are not marked.
          </span>
        </span>
      </label>
      {error && (
        <div className="mt-2">
          <Alert type="error" size="sm">
            <span className="text-2xs">{error}</span>
          </Alert>
        </div>
      )}
    </section>
  );
}
