import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { fieldFor, notSetText } from "core/config/modelEdit/modelEditFields";
import type {
  KeyStorage,
  ProviderConnectionKey,
  ProviderSetupInfo,
  SetupSelectRole,
} from "core/config/providerSetup";
import { defaultSecretName } from "core/config/providerSecretName";
import type { DetectedLocalServer } from "core/llm/localServers";
import { hasConnectionTest } from "core/util/anthropicSurfaceTest";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Input } from "..";
import { Button } from "../ui";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import {
  areRequiredFieldsFilled,
  buildModelFromForm,
  getBedrockConnectionParams,
  getRenderableFields,
  isFieldVisible,
} from "../../forms/addModelFormUtils";
import { listBedrockModelsFor } from "../../forms/bedrockModels";
import { BedrockConnectionTester } from "../../forms/BedrockConnectionTester";
import { FormSelect } from "../../forms/FormSelect";
import { OpenAICompatConnectionTester } from "../../forms/OpenAICompatConnectionTester";
import {
  BedrockEndpointModel,
  bedrockOptionsToPackages,
  computeModelLists,
} from "../../forms/modelListUtils";
import {
  fetchedToPackages,
  fetchProviderModels,
  CATALOGUE_HOSTS,
  catalogueAnswered,
  loadCachedOpenRouterList,
  loadCatalogPolicy,
  markCatalogueAnswered,
  openRouterListFetchedAt,
  refreshProviderCatalogue,
  saveCatalogPolicy,
  type CatalogPolicy,
} from "../../pages/AddNewModel/configs/fetchProviderModels";
import {
  DisplayInfo,
  ModelPackage,
} from "../../pages/AddNewModel/configs/models";
import {
  ProviderInfo,
  providers,
} from "../../pages/AddNewModel/configs/providers";
import { useAppSelector } from "../../redux/hooks";
import ModelSelectionListbox from "../modelSelection/ModelSelectionListbox";
import { ModelInfoFreshness } from "../ModelInfoFreshness";
import { OpenRouterCataloguePrompt } from "./CataloguePrompt";
import { ConnectionMore } from "./ConnectionMore";
import { LocalServerPicker } from "./LocalServerPicker";
import { ModelChecklist } from "./ModelChecklist";
import { FactsTarget, toolsFact, toolsSummary } from "./modelFacts";
import { NothingYet } from "./NothingYet";
import {
  buildChecklistRows,
  buildSaveRequest,
  connectionFromModel,
  defaultUseFor,
  describeConnection,
  describeKeyPlan,
  diffSelection,
  EMPTY_MORE_OPTIONS,
  findConnection,
  initialChecked,
  isOpenAICloud,
  KeyChoice,
  keyProblem,
  keyStorageOptions,
  MoreOptionsForm,
  notACompletionModel,
  notSetApiBase,
  NUMBERED_STEPS,
  plainConnectionFailure,
  requestOptionsFromForm,
  rolesToWrite,
  sameConnection,
  SetupStep,
  timeoutProblem,
  USE_FOR,
  useForLine,
} from "./providerSetupUtils";
import { authLabel } from "../../pages/config/components/providerConnectionText";
import { ReviewStep } from "./ReviewStep";
import { StartScreen } from "./StartScreen";
import {
  looksLikeAddress,
  looksLikeCompleteKey,
  useAutoTest,
} from "./useAutoTest";
import { UseForStep } from "./UseForStep";
import { hostPort, useLocalServerDetection } from "./useLocalServerDetection";

// The words after "Not set: " for the AWS profile, from the field table
const profileField = fieldFor(["env", "profile"]);
const PROFILE_NOT_SET = profileField
  ? notSetText(profileField, { provider: "bedrock", model: "" })
  : "the default credential chain";

export interface ProviderSetupFlowProps {
  /** Provider id to start with (for example "anthropic"). */
  initialProvider?: string;
  /** Edit this configured connection instead of starting a new one. */
  initialConnection?: ProviderConnectionKey;
  /**
   * Open at this step. "models" applies only with `initialConnection` (a
   * connection that is already set up has its credentials); otherwise the
   * flow starts at the credentials.
   */
  initialStep?: SetupStep;
  /**
   * Only ask for the key of this secret and store it; config.yaml is not
   * changed (the reference in it is already correct).
   */
  enterKey?: { secretName: string };
  onDone: () => void;
  onCancel?: () => void;
}

const POPULAR_PROVIDERS = [
  "openai-compatible",
  "openai",
  "anthropic",
  "mistral",
  "gemini",
  "azure",
  "ollama",
  "openrouter",
];

const isBedrockProvider = (provider: string) =>
  provider === "bedrock" || provider === "bedrock-mantle";

/**
 * The secret name slug: a local server's key is not the OpenAI key, though
 * both use the "openai" provider.
 */
const secretSlug = (p: ProviderInfo) => (p.localServer ? "local" : p.provider);

/**
 * The entry to start with. A configured "openai" connection to any other
 * server than OpenAI's opens as a local server.
 */
function startingProvider(
  initialProvider?: string,
  initialConnection?: ProviderConnectionKey,
): ProviderInfo {
  if (
    initialProvider === "openai" &&
    initialConnection?.apiBase &&
    !isOpenAICloud(initialConnection.apiBase)
  ) {
    return providers["openai-compatible"]!;
  }
  return (
    (initialProvider && providers[initialProvider]) || providers["anthropic"]!
  );
}

function providerLists() {
  const all = Object.values(providers).filter((p): p is ProviderInfo => !!p);
  const byTitle = (a: ProviderInfo, b: ProviderInfo) =>
    a.title.localeCompare(b.title);
  const popularTitles = POPULAR_PROVIDERS.map((id) => providers[id]?.title);
  return {
    popular: all.filter((p) => popularTitles.includes(p.title)).sort(byTitle),
    other: all.filter((p) => !popularTitles.includes(p.title)).sort(byTitle),
  };
}

/**
 * One flow to add a model. Opened with nothing to go on ("Add a model", the
 * onboarding card) it first asks what the person has; every answer then takes
 * the same path: the connection, a model checklist, what to use the model
 * for, and a review. Also used by "Manage models" and "Enter key", which
 * start further in. Nothing is written until the review step is confirmed.
 */
export function ProviderSetupFlow({
  initialProvider,
  initialConnection,
  initialStep,
  enterKey,
  onDone,
  onCancel,
}: ProviderSetupFlowProps) {
  const ideMessenger = useContext(IdeMessengerContext);
  const lists = useMemo(providerLists, []);

  const [provider, setProvider] = useState<ProviderInfo>(() =>
    startingProvider(initialProvider, initialConnection),
  );
  const startAtModels =
    initialStep === "models" && !!initialConnection && !enterKey;
  // Nothing says which provider: the first question is what the person has.
  const startAtStart = !initialProvider && !initialConnection && !enterKey;
  const [step, setStep] = useState<SetupStep>(
    startAtModels ? "models" : startAtStart ? "start" : "credentials",
  );
  // "Nothing yet" is a second page of the start screen, not a step.
  const [showNothing, setShowNothing] = useState(false);
  // The address is on another machine: no search of this one, no usual ports.
  const [onNetwork, setOnNetwork] = useState(false);
  const detection = useLocalServerDetection(startAtStart);
  const [setup, setSetup] = useState<ProviderSetupInfo>();
  const formMethods = useForm();
  const values = formMethods.watch();

  const [storage, setStorage] = useState<KeyStorage>("env");
  const [secretName, setSecretName] = useState(
    enterKey?.secretName ?? defaultSecretName(secretSlug(provider)),
  );
  const [keyTouched, setKeyTouched] = useState(false);

  const [liveModels, setLiveModels] = useState<ModelPackage[]>([]);
  const [refreshError, setRefreshError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  // Bumped when a fetched catalogue replaces a provider's bundled list.
  const [, setCatalogueVersion] = useState(0);
  const providerRef = useRef(provider.provider);
  providerRef.current = provider.provider;

  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [windows, setWindows] = useState<Record<string, string>>({});
  // "More" on the connection step. Empty fields are not written anywhere.
  const [moreApiBase, setMoreApiBase] = useState("");
  const [moreOptions, setMoreOptions] =
    useState<MoreOptionsForm>(EMPTY_MORE_OPTIONS);
  // The "Use for" ticks, once the person has changed one; until then they
  // follow the models being added (defaultUseFor).
  const [useForChoice, setUseForChoice] = useState<Set<SetupSelectRole>>();
  const selectedByRole = useAppSelector(
    (state) => state.config.config.selectedModelByRole,
  );
  const chatModels = useAppSelector(
    (state) => state.config.config.modelsByRole.chat.length,
  );
  const [confirmedRemoval, setConfirmedRemoval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [warning, setWarning] = useState<string>();
  // Set when the key went to secure storage and ~/.continuous/.env still has a
  // plaintext copy: the user is asked before anything is removed.
  const [envCopy, setEnvCopy] = useState<string>();
  const [removingEnvCopy, setRemovingEnvCopy] = useState(false);

  // What is configured today, and where keys can be kept.
  useEffect(() => {
    let cancelled = false;
    void ideMessenger
      .request("config/getProviderSetup", undefined)
      .then((res) => {
        if (cancelled || res.status !== "success") return;
        setSetup(res.content);
        setStorage(res.content.preferredKeyStorage);
      })
      .catch(() => {
        // The setup info only refines defaults; the flow works without it.
      });
    return () => {
      cancelled = true;
    };
  }, [ideMessenger]);

  // Prefill the connection fields when editing.
  useEffect(() => {
    if (!initialConnection) return;
    for (const [key, value] of Object.entries(initialConnection)) {
      formMethods.setValue(key, value);
    }
  }, [initialConnection]);

  // Set when a found server is chosen on the start screen: its list arrives
  // with the provider change and must survive it.
  const keepList = useRef(false);

  // New provider: new default name, no leftover list.
  useEffect(() => {
    if (keepList.current) keepList.current = false;
    else setLiveModels([]);
    setRefreshError(undefined);
    setMoreApiBase("");
    if (!enterKey) {
      setSecretName(defaultSecretName(secretSlug(provider)));
      setKeyTouched(false);
    }
  }, [provider]);

  const isBedrock = isBedrockProvider(provider.provider);
  const isLocal = !!provider.localServer;
  const isOpenAICompat =
    !isBedrock && (isLocal || hasConnectionTest(provider.provider));
  const allFields = provider.collectInputFor ?? [];
  const apiKeyField = allFields.find((f) => f.key === "apiKey");
  // Set when the key is only one of several ways to sign in, as on Bedrock.
  const keyIsOptionalAuth = !!apiKeyField?.showWhen;
  // A local server's key is optional: only one started with a key needs it.
  const hasKeyField =
    isLocal ||
    (!!provider.apiKeyUrl &&
      (!keyIsOptionalAuth || isFieldVisible(apiKeyField, values, allFields)));

  // The form asks for the address itself (a local server, watsonx). Any other
  // provider has its API base under "More".
  const hasAddressField = getRenderableFields(provider, values).some(
    (f) => f.key === "apiBase",
  );

  // The connection the form describes, as core will match it.
  const connection = useMemo(() => {
    const model = buildModelFromForm(provider, provider.packages[0], values);
    const base = moreApiBase.trim();
    return connectionFromModel(
      base && !model.apiBase ? { ...model, apiBase: base } : model,
    );
  }, [provider, values, moreApiBase]);
  // When editing, the connection in config.yaml is the one the form started
  // from, even after its endpoint field is changed: that edit moves it.
  const editing = !enterKey ? initialConnection : undefined;
  const connectionMoved = !!editing && !sameConnection(editing, connection);
  const configured = findConnection(
    setup?.connections ?? [],
    provider.provider,
    editing ?? connection,
  );
  const configuredModels = configured?.models ?? [];
  // A new connection is saved as a provider account with catalog models;
  // one already set up the old way (models with their own connection) is
  // edited as it is. A server found by Detect suggests the account's name.
  const [detectedName, setDetectedName] = useState<string>();
  const accountForSave = configured?.account
    ? { name: configured.account }
    : configured
      ? undefined
      : { name: isLocal ? detectedName : undefined };
  const hasStoredKey = (configured?.key.state ?? "none") !== "none";

  // A Bedrock connection opens with the way it signs in today: its profile,
  // its key (in the config or AWS_BEARER_TOKEN_BEDROCK), or the default
  // chain. The form's default (a key) would hide the profile and move the
  // connection off it on save.
  const authModeSet = useRef(false);
  useEffect(() => {
    if (!editing || !isBedrockProvider(provider.provider)) return;
    if (authModeSet.current) return;
    if (!editing.profile && !setup) return; // wait for how it signs in
    authModeSet.current = true;
    const mode = editing.profile
      ? "profile"
      : hasStoredKey || configured?.key.envVar
        ? "apiKey"
        : "default";
    formMethods.setValue("authMode", mode);
  }, [editing, setup, configured, provider.provider]);

  // A replacement key goes where the current one is read: secure storage
  // is read before ~/.continuous/.env, so one left there would win.
  const storageTouched = useRef(false);
  useEffect(() => {
    if (storageTouched.current || enterKey) return;
    const at = configured?.key.storedIn;
    if (at?.secure) setStorage("secure");
    else if (at?.env) setStorage("env");
  }, [configured?.key.storedIn?.secure, configured?.key.storedIn?.env]);

  // Reuse the secret name the connection already refers to.
  useEffect(() => {
    if (!enterKey && configured?.key.secretName && !keyTouched) {
      setSecretName(configured.key.secretName);
    }
  }, [configured?.key.secretName]);

  const rawLists = computeModelLists(provider, liveModels);
  const real = (p: ModelPackage) => p.params.model !== "placeholder";
  const modelLists = {
    ...rawLists,
    top: rawLists.top.filter(real),
    other: rawLists.other?.filter(real),
  };
  const noModelsYet = modelLists.top.length === 0 && !modelLists.other?.length;
  const [, setAnswerTick] = useState(0);
  // OpenRouter: what the user's settings say about asking, and whether a dated
  // copy of its list is already on this computer. Both are local reads; until
  // they arrive the prompt is not shown.
  const [orState, setOrState] = useState<{
    policy: CatalogPolicy;
    haveCopy: boolean;
  }>();
  const isOpenRouter = provider.provider === "openrouter";
  useEffect(() => {
    if (!isOpenRouter) return;
    let cancelled = false;
    void (async () => {
      const [policy, date] = await Promise.all([
        loadCatalogPolicy(ideMessenger),
        loadCachedOpenRouterList(ideMessenger),
      ]);
      if (cancelled) return;
      setOrState({ policy, haveCopy: !!date });
      if (date) setCatalogueVersion((v) => v + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpenRouter, ideMessenger]);
  // Only "Only when I ask" offers the OpenRouter download here. Automatic
  // needs no question (core keeps the list current); off never fetches.
  // Ollama always asks: its list is fetched only from its own setup.
  const showCataloguePrompt =
    !!CATALOGUE_HOSTS[provider.provider] &&
    !catalogueAnswered(provider.provider) &&
    (!isOpenRouter ||
      (orState !== undefined && orState.policy === "ask" && !orState.haveCopy));
  const openRouterOff = isOpenRouter && orState?.policy === "off";
  const groups = useMemo(
    () => buildChecklistRows(modelLists, configuredModels),
    [modelLists.top, modelLists.other, configuredModels],
  );

  // Start from what is configured (or the popular models) when the target
  // connection changes.
  const connectionId = `${provider.provider}|${JSON.stringify(editing ?? connection)}|${!!setup}`;
  // Until a box is changed by hand, the selection follows the list: the
  // provider's own model list replaces the presets when it arrives, and
  // presets the server does not have must not stay selected (and be saved).
  const selectionTouched = useRef(false);
  useEffect(() => {
    selectionTouched.current = false;
    setChecked(initialChecked(groups, configuredModels));
    setConfirmedRemoval(false);
  }, [connectionId]);
  const listKey = JSON.stringify(
    [groups.configuredOnly, groups.top, groups.other].map((rows) =>
      rows.map((r) => r.model),
    ),
  );
  useEffect(() => {
    if (!selectionTouched.current) {
      setChecked(initialChecked(groups, configuredModels));
    }
  }, [listKey]);

  const keyChoice: KeyChoice = {
    storage,
    secretName,
    value: formMethods.watch("apiKey") ?? "",
  };
  const keyRequired = enterKey
    ? true
    : hasKeyField && !isLocal && !hasStoredKey;
  const keyIssue = hasKeyField
    ? keyProblem(keyChoice, { keyRequired })
    : undefined;
  // A key that is already set up satisfies the provider's required key field.
  const fieldsFilled = areRequiredFieldsFilled(
    provider,
    hasStoredKey && !values.apiKey ? { ...values, apiKey: "stored" } : values,
  );
  const requestOptions = requestOptionsFromForm(moreOptions);
  const moreSet = Object.keys(requestOptions).length > 0;
  const moreIssue =
    timeoutProblem(moreOptions.timeout) ??
    timeoutProblem(moreOptions.connectTimeout);
  const canContinue = enterKey
    ? !keyIssue && keyChoice.value !== ""
    : fieldsFilled && !keyIssue && !moreIssue;

  // The key section is sent only when there is something to say about it.
  const sendKey =
    hasKeyField && (keyChoice.value !== "" || storage === "envVar");
  const keyForRequest = sendKey ? keyChoice : undefined;

  const diff = diffSelection(groups, configuredModels, checked);
  // What was set under "More" goes to the account, or to models being added
  const moreChanges = moreSet && (!!accountForSave || diff.add.length > 0);
  const hasChanges =
    diff.add.length > 0 ||
    diff.remove.length > 0 ||
    sendKey ||
    connectionMoved ||
    moreChanges;
  const needsConfirm = diff.remove.length > 0 && !confirmedRemoval;

  // "Use for" is about the models being added; with none there is no such step.
  const adding = diff.add.map((row) => ({
    model: row.model,
    title: row.title,
  }));
  const addingKey = adding.map((m) => m.model).join("|");
  const useForDefault = useMemo(
    () =>
      defaultUseFor(
        provider.provider,
        adding.map((m) => m.model),
      ),
    [provider.provider, addingKey],
  );
  const useFor = useForChoice ?? useForDefault;
  const steps = NUMBERED_STEPS.filter(
    (s) => s !== "useFor" || adding.length > 0,
  );
  const currentByRole: Partial<Record<SetupSelectRole, string>> = {};
  for (const { role } of USE_FOR) {
    const title = selectedByRole?.[role]?.title;
    if (title) currentByRole[role] = title;
  }

  const factsFor: FactsTarget = {
    provider: provider.provider,
    localServer: isLocal,
    apiBase: connection.apiBase,
    crossRegionInference: values.crossRegionInference,
    region: connection.region,
  };
  /** "yes", "9 of 14" or "not reported" for the ids a server listed. */
  function toolsFor(ids: string[]): string {
    const known = new Map(
      [...liveModels, ...modelLists.top, ...(modelLists.other ?? [])].map(
        (p) => [p.params.model, p] as const,
      ),
    );
    return toolsSummary(
      ids.map((id) => toolsFact(factsFor, known.get(id), id)),
    );
  }

  // The address a test goes to: the form's own field, or the one under "More"
  const testBase = isLocal
    ? connection.apiBase
    : values.apiBase || moreApiBase.trim() || undefined;
  const autoTest = useAutoTest({
    signature: `${provider.provider}|${testBase ?? ""}|${values.apiKey ?? ""}`,
    canTest:
      step === "credentials" &&
      !enterKey &&
      isOpenAICompat &&
      fieldsFilled &&
      // A key goes only to the provider chosen here, and only once there is one
      (isLocal ? looksLikeAddress(connection.apiBase) : !!values.apiKey),
    looksComplete: isLocal
      ? looksLikeAddress(connection.apiBase)
      : looksLikeCompleteKey(values.apiKey),
  });

  /** Go on with a server found on this computer: its address and list are known. */
  function chooseServer(server: DetectedLocalServer) {
    const local = providers["openai-compatible"]!;
    if (provider !== local) {
      keepList.current = true;
      setProvider(local);
    }
    formMethods.setValue("apiBase", server.apiBase);
    formMethods.setValue("apiKey", "");
    setDetectedName(server.title);
    setRefreshError(undefined);
    setLiveModels(fetchedToPackages(server.models, local.provider));
    setOnNetwork(false);
    setShowNothing(false);
    autoTest.picked();
    // A server that wants a key, or has no model loaded, has something to
    // sort out on the connection step first.
    setStep(
      server.needsKey || server.models.length === 0 ? "credentials" : "models",
    );
  }

  /** Go to the connection step for one of the start screen's other answers. */
  function chooseProvider(next: ProviderInfo, network = false) {
    if (provider !== next) setProvider(next);
    formMethods.setValue("apiKey", "");
    // A server on another machine has no usual address to start from
    if (network) formMethods.setValue("apiBase", "");
    setOnNetwork(network);
    setShowNothing(false);
    setStep("credentials");
  }

  const catalogueHost = CATALOGUE_HOSTS[provider.provider];
  const canRefresh =
    isBedrock || isLocal
      ? fieldsFilled
      : catalogueHost
        ? !openRouterOff
        : !!keyChoice.value;

  // Automatic updates and no list on this computer yet (the background
  // refresh has not run, or could not): get it now instead of asking.
  const autoPulled = useRef(false);
  useEffect(() => {
    if (
      !isOpenRouter ||
      orState?.policy !== "automatic" ||
      orState.haveCopy ||
      autoPulled.current
    ) {
      return;
    }
    autoPulled.current = true;
    void refreshModels();
  }, [isOpenRouter, orState]);

  async function refreshModels() {
    const forProvider = provider.provider;
    setRefreshing(true);
    setRefreshError(undefined);
    try {
      if (CATALOGUE_HOSTS[forProvider]) {
        // The only request that leaves the machine for these providers.
        const result = await refreshProviderCatalogue(
          ideMessenger,
          forProvider,
        );
        if (!result.ok) {
          return setRefreshError(
            `Could not reach ${CATALOGUE_HOSTS[forProvider]}${
              result.error ? ` (${result.error})` : ""
            }. Showing the ${openRouterListFetchedAt() && forProvider === "openrouter" ? "last downloaded" : "bundled"} list.`,
          );
        }
        setCatalogueVersion((v) => v + 1);
        return;
      }
      if (isBedrockProvider(forProvider)) {
        const result = await listBedrockModelsFor(
          ideMessenger,
          getBedrockConnectionParams(provider, provider.packages[0], values),
        );
        if (!result.ok) return setRefreshError(result.error);
        applyBedrock(result.models);
        return;
      }
      const fetched = await fetchProviderModels(
        ideMessenger,
        forProvider,
        formMethods.getValues("apiKey"),
        // The form's value, or the field's default when it was not edited.
        isLocal
          ? connection.apiBase
          : formMethods.getValues("apiBase") || moreApiBase.trim() || undefined,
      );
      if (fetched.length === 0) {
        setRefreshError(
          isLocal
            ? "The server listed no models. Check that a model is loaded."
            : "No models were returned. Check the API key.",
        );
        return;
      }
      if (providerRef.current === forProvider) {
        setLiveModels(fetched);
        // A server that names itself names the account, as Detect does
        const server = fetched.find((p) => p.server)?.server;
        if (isLocal && server) setDetectedName((d) => d ?? server);
      }
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  }

  // Opened at the checklist (Manage models): a local server's own list is the
  // only one that applies, as after Next. Waits for the prefilled address.
  const pendingLocalList = useRef(startAtModels);
  useEffect(() => {
    if (!pendingLocalList.current || !isLocal || !connection.apiBase) return;
    if (connectionMoved) return; // the field default, before the prefill
    pendingLocalList.current = false;
    if (liveModels.length === 0) void refreshModels();
  }, [isLocal, connection.apiBase, connectionMoved]);

  /** Each Bedrock entry lists its own endpoint's models only. */
  function applyBedrock(models: BedrockEndpointModel[]) {
    const endpoint =
      provider.provider === "bedrock-mantle" ? "mantle" : "runtime";
    setLiveModels(
      bedrockOptionsToPackages(
        models.filter((m) => m.endpoint === endpoint),
        provider.provider as "bedrock" | "bedrock-mantle",
      ),
    );
  }

  function toggle(model: string) {
    selectionTouched.current = true;
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(model)) next.delete(model);
      else next.add(model);
      return next;
    });
    setConfirmedRemoval(false);
  }

  async function saveKeyOnly() {
    setSaving(true);
    setError(undefined);
    try {
      const res = await ideMessenger.request("config/setSecret", {
        secretName,
        value: keyChoice.value,
        storage: storage === "secure" ? "secure" : "env",
      });
      if (res.status !== "success" || !res.content.stored) {
        setError(
          (res.status === "success" ? res.content.error : undefined) ??
            "Could not save the key",
        );
        return;
      }
      formMethods.setValue("apiKey", "");
      if (res.content.warning) setWarning(res.content.warning);
      if (res.content.envShadowed) setEnvCopy(secretName);
      else onDone();
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const request = buildSaveRequest({
        provider,
        editing,
        values,
        diff,
        key: keyForRequest,
        useLiveTitles: isBedrock && modelLists.isLive,
        account: accountForSave,
        windows,
        apiBase: moreApiBase,
        useFor,
        requestOptions,
      });
      const res = await ideMessenger.request(
        "config/saveProviderModels",
        request,
      );
      if (res.status !== "success" || !res.content.saved) {
        setError(
          (res.status === "success" ? res.content.error : undefined) ??
            "Could not save",
        );
        return;
      }
      formMethods.setValue("apiKey", "");
      if (res.content.warning) setWarning(res.content.warning);
      if (res.content.envShadowedSecret) {
        setEnvCopy(res.content.envShadowedSecret);
      } else {
        onDone();
      }
    } finally {
      setSaving(false);
    }
  }

  async function removeEnvCopy() {
    if (!envCopy) return;
    setRemovingEnvCopy(true);
    setError(undefined);
    try {
      const res = await ideMessenger.request("config/removeEnvSecret", {
        secretName: envCopy,
      });
      if (res.status !== "success" || !res.content.removed) {
        setError(
          (res.status === "success" ? res.content.error : undefined) ??
            "Could not remove the line from ~/.continuous/.env",
        );
        return;
      }
      onDone();
    } finally {
      setRemovingEnvCopy(false);
    }
  }

  const storageOptions = keyStorageOptions(
    setup?.secureStorageAvailable ?? false,
  );
  const storageChoices = enterKey
    ? storageOptions.filter((o) => o.value === "secure" || o.value === "env")
    : storageOptions;

  const keySection = hasKeyField && (
    <div className="flex flex-col gap-2">
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="apiKey">
          {keyIsOptionalAuth ? apiKeyField.label : "API key"}
        </label>
        <Input
          id="apiKey"
          className="w-full"
          type="password"
          autoComplete="off"
          placeholder={
            hasStoredKey && !enterKey
              ? "saved - leave blank to keep"
              : isLocal
                ? "Optional: only if the server was started with a key"
                : `Enter your ${provider.title} API key`
          }
          {...formMethods.register("apiKey")}
          onPaste={autoTest.pasted}
          onInput={autoTest.typed}
        />
        {provider.apiKeyUrl && (
          <span className="mt-1 block text-xs text-description-muted">
            <a
              className="cursor-pointer text-inherit underline"
              onClick={() => ideMessenger.post("openUrl", provider.apiKeyUrl!)}
            >
              Click here
            </a>{" "}
            to create a {provider.title} API key
          </span>
        )}
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="keyStorage">
          Keep the key in
        </label>
        <FormSelect
          id="keyStorage"
          value={storage}
          onChange={(e) => {
            storageTouched.current = true;
            setStorage(e.target.value as KeyStorage);
          }}
        >
          {storageChoices.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </FormSelect>
      </div>
      {configured && !enterKey && (
        <span
          className="text-xs [overflow-wrap:anywhere] text-description-muted"
          data-testid="current-key"
        >
          In use now: {authLabel(configured).text}
        </span>
      )}
      {enterKey && (
        <span className="text-xs text-description-muted">
          Saved as <code>{enterKey.secretName}</code>. config.yaml already
          refers to it and is not changed.
        </span>
      )}
      {keyIssue && keyChoice.value !== "" && (
        <span className="text-xs text-warning">{keyIssue}</span>
      )}
    </div>
  );

  if (envCopy) {
    return (
      <div
        className="mx-auto box-border flex w-full max-w-[30rem] min-w-0 flex-col gap-4 p-4"
        data-testid="env-copy-prompt"
      >
        <h2 className="m-0 text-center text-lg">Key saved</h2>
        <p className="m-0 text-sm">
          The key is in secure storage, which Continuous reads first.{" "}
          <code>{envCopy}</code> is also set in plaintext in{" "}
          <code>~/.continuous/.env</code>. Remove that line?
        </p>
        {error && (
          <div className="text-xs text-error" role="alert">
            {error}
          </div>
        )}
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onDone}>
            Keep it
          </Button>
          <Button
            className="flex-1"
            disabled={removingEnvCopy}
            onClick={removeEnvCopy}
          >
            Remove from .env
          </Button>
        </div>
      </div>
    );
  }

  // The secret's name as "More" shows it: empty until the person types one
  const defaultName =
    configured?.key.secretName ?? defaultSecretName(secretSlug(provider));
  const secretNameMore =
    hasKeyField && storage !== "inline" && !enterKey
      ? {
          value: keyTouched ? secretName : "",
          inUse: defaultName,
          why: configured?.key.secretName
            ? "the name this connection already uses"
            : "built from the provider's name",
          onChange: (value: string) => {
            setSecretName(value === "" ? defaultName : value);
            setKeyTouched(value !== "");
          },
        }
      : undefined;

  // What "More" will write, in words, for the review
  const moreLines = [
    moreApiBase.trim() ? `API base ${moreApiBase.trim()}` : undefined,
    requestOptions.timeout !== undefined
      ? `Request timeout ${requestOptions.timeout} s`
      : undefined,
    requestOptions.connectTimeout !== undefined
      ? `Connect timeout ${requestOptions.connectTimeout} s`
      : undefined,
    requestOptions.proxy ? `Proxy ${requestOptions.proxy}` : undefined,
    requestOptions.verifySsl !== undefined
      ? `Verify TLS certificates: ${requestOptions.verifySsl ? "on" : "off"}`
      : undefined,
    requestOptions.useSystemCa !== undefined
      ? `Trust the system certificate store: ${requestOptions.useSystemCa ? "on" : "off"}`
      : undefined,
    requestOptions.caBundlePath
      ? `CA bundle files: ${requestOptions.caBundlePath.join(", ")}`
      : undefined,
  ].filter((line): line is string => !!line);

  const wide = step === "start" || step === "models";
  return (
    <div
      // Two whole strings: the class sorter strips a space inside a template
      className={
        wide
          ? "mx-auto box-border flex w-full max-w-[36rem] min-w-0 flex-col gap-4 p-4"
          : "mx-auto box-border flex w-full max-w-[30rem] min-w-0 flex-col gap-4 p-4"
      }
      data-testid="provider-setup-flow"
    >
      <h2 className="m-0 text-center text-lg">
        {enterKey
          ? `Enter your ${provider.title} key`
          : initialConnection
            ? `Edit ${provider.title}`
            : "Add a model"}
      </h2>

      {!enterKey && step !== "start" && (
        <div
          className="text-center text-xs text-description-muted"
          data-testid="setup-step-count"
        >
          Step {steps.indexOf(step) + 1} of {steps.length}
        </div>
      )}

      {step === "start" && !showNothing && (
        <>
          <StartScreen
            detection={detection}
            chatModels={chatModels}
            onApiKey={() =>
              // Coming back from a server: a key is for a provider again
              chooseProvider(
                provider.localServer ? providers["anthropic"]! : provider,
              )
            }
            onServer={chooseServer}
            onLocalAddress={() =>
              chooseProvider(providers["openai-compatible"]!)
            }
            onNetwork={() =>
              chooseProvider(providers["openai-compatible"]!, true)
            }
            onNothing={() => setShowNothing(true)}
          />
          {onCancel && (
            <div className="flex">
              <Button variant="secondary" onClick={onCancel} className="flex-1">
                Cancel
              </Button>
            </div>
          )}
        </>
      )}

      {step === "start" && showNothing && (
        <>
          <NothingYet
            detection={detection}
            onUseServer={chooseServer}
            onHaveKey={(id) => chooseProvider(providers[id]!)}
          />
          <div className="flex">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => setShowNothing(false)}
            >
              Back
            </Button>
          </div>
        </>
      )}

      {step !== "start" && showCataloguePrompt && !enterKey && isOpenRouter && (
        <OpenRouterCataloguePrompt
          onPull={(dontAskAgain) => {
            if (dontAskAgain) void saveCatalogPolicy(ideMessenger, "never");
            markCatalogueAnswered(provider.provider);
            setAnswerTick((v) => v + 1);
            void refreshModels();
          }}
          onNotNow={(dontAskAgain) => {
            if (dontAskAgain) {
              void saveCatalogPolicy(ideMessenger, "never");
              setOrState((s) => ({ haveCopy: false, ...s, policy: "never" }));
            }
            markCatalogueAnswered(provider.provider);
            setAnswerTick((v) => v + 1);
          }}
        />
      )}

      {step !== "start" &&
        showCataloguePrompt &&
        !enterKey &&
        !isOpenRouter && (
          <div
            role="region"
            aria-label="Download model list"
            className="flex flex-col gap-2 rounded border border-solid border-description-muted p-2 text-xs"
          >
            <span>
              Download the latest model list from {catalogueHost}? This contacts
              that site.
            </span>
            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={() => {
                  markCatalogueAnswered(provider.provider);
                  setAnswerTick((v) => v + 1);
                  void refreshModels();
                }}
              >
                Download
              </Button>
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => {
                  markCatalogueAnswered(provider.provider);
                  setAnswerTick((v) => v + 1);
                }}
              >
                Not now
              </Button>
            </div>
          </div>
        )}

      {step === "credentials" && (
        <div className="flex flex-col gap-4">
          {!enterKey && !initialConnection && (
            <div>
              <label className="block text-sm font-medium">Provider</label>
              <ModelSelectionListbox
                selectedProvider={provider}
                setSelectedProvider={(val: DisplayInfo) => {
                  const match = [...lists.popular, ...lists.other].find(
                    (p) => p.title === val.title,
                  );
                  if (match) {
                    formMethods.setValue("apiKey", "");
                    setProvider(match);
                  }
                }}
                topOptions={lists.popular}
                otherOptions={lists.other}
                searchPlaceholder="Search providers..."
              />
            </div>
          )}

          {!enterKey && isLocal && !onNetwork && (
            <LocalServerPicker
              apiBase={connection.apiBase}
              onPick={(apiBase, server) => {
                autoTest.picked();
                formMethods.setValue("apiBase", apiBase);
                setDetectedName(server?.title);
                setRefreshError(undefined);
                setLiveModels(
                  server && server.models.length > 0
                    ? fetchedToPackages(server.models, provider.provider)
                    : [],
                );
              }}
            />
          )}

          {/* A server is known by its address: that comes before its optional key */}
          {!keyIsOptionalAuth && !isLocal && keySection}

          {!enterKey &&
            getRenderableFields(provider, values)
              .filter((field) => field.key !== "apiKey")
              .map((field) => (
                <div key={`${provider.provider}-${field.key}`}>
                  <label
                    className="mb-1 block text-sm font-medium"
                    htmlFor={field.key}
                  >
                    {field.label}
                  </label>
                  {field.inputType === "select" ? (
                    <FormSelect
                      id={field.key}
                      defaultValue={field.defaultValue}
                      {...formMethods.register(field.key)}
                    >
                      {(
                        field.choices ??
                        (field.options ?? []).map((o) => ({
                          value: o,
                          label: o,
                        }))
                      ).map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </FormSelect>
                  ) : (
                    <Input
                      id={field.key}
                      className="w-full"
                      type={
                        field.inputType === "password" ? "password" : "text"
                      }
                      defaultValue={
                        onNetwork && field.key === "apiBase"
                          ? ""
                          : field.defaultValue
                      }
                      placeholder={
                        onNetwork && field.key === "apiBase"
                          ? "e.g. http://192.168.1.50:8080/v1/"
                          : `${field.placeholder ?? ""}`
                      }
                      {...formMethods.register(field.key)}
                      {...(field.key === "apiBase"
                        ? {
                            onPaste: autoTest.pasted,
                            onInput: autoTest.typed,
                          }
                        : {})}
                    />
                  )}
                  {field.description && (
                    <span className="mt-1 block text-xs text-description-muted">
                      {field.description}
                    </span>
                  )}
                </div>
              ))}

          {(keyIsOptionalAuth || isLocal) && keySection}

          {!enterKey && isBedrock && (
            <BedrockConnectionTester
              connection={getBedrockConnectionParams(
                provider,
                provider.packages[0],
                values,
              )}
              model={provider.packages[0].params.model}
              canTest={fieldsFilled}
              onModelsLoaded={(models) => {
                setRefreshError(undefined);
                if (!models) setLiveModels([]);
                else applyBedrock(models);
              }}
            />
          )}

          {!enterKey && isOpenAICompat && (
            <OpenAICompatConnectionTester
              provider={provider.provider}
              apiBase={testBase}
              apiKey={values.apiKey}
              model={provider.packages[0].params.model}
              modelTitle={provider.packages[0].title}
              canTest={fieldsFilled}
              autoRunToken={autoTest.token}
              addressRequired={isLocal}
              toolsFor={toolsFor}
              describeError={(error) =>
                plainConnectionFailure(
                  { provider: provider.provider, apiBase: testBase },
                  error,
                )
              }
            />
          )}

          {!enterKey && (
            <ConnectionMore
              apiBase={
                hasAddressField
                  ? undefined
                  : {
                      value: moreApiBase,
                      onChange: (value) => {
                        autoTest.typed();
                        setMoreApiBase(value);
                      },
                      notSet: notSetApiBase(provider.provider),
                    }
              }
              aws={
                isBedrock
                  ? {
                      region: connection.region,
                      profile: connection.profile,
                      profileNotSet: PROFILE_NOT_SET,
                    }
                  : undefined
              }
              secretName={secretNameMore}
              options={moreOptions}
              onOptions={setMoreOptions}
            />
          )}

          {error && (
            <div className="text-xs text-error" role="alert">
              {error}
            </div>
          )}
          {warning && <div className="text-xs text-warning">{warning}</div>}

          <div className="flex gap-2">
            {startAtStart ? (
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => setStep("start")}
              >
                Back
              </Button>
            ) : (
              onCancel && (
                <Button
                  variant="secondary"
                  onClick={onCancel}
                  className="flex-1"
                >
                  Cancel
                </Button>
              )
            )}
            {enterKey ? (
              <Button
                className="flex-1"
                disabled={!canContinue || saving}
                onClick={saveKeyOnly}
              >
                Save key
              </Button>
            ) : (
              <Button
                className="flex-1"
                disabled={!canContinue}
                onClick={() => {
                  setStep("models");
                  // A local server's own list is the only one that applies.
                  if (isLocal && liveModels.length === 0) void refreshModels();
                }}
              >
                Next
              </Button>
            )}
          </div>
        </div>
      )}

      {step === "models" && (
        <div className="flex min-w-0 flex-col gap-3">
          {isLocal && detectedName && liveModels.length > 0 && (
            <span
              className="text-xs break-words text-description-muted"
              data-testid="found-connection-line"
            >
              Connected to {detectedName} at{" "}
              {hostPort(connection.apiBase ?? "")}. {liveModels.length} model
              {liveModels.length === 1 ? "" : "s"}. Tools:{" "}
              {toolsFor(liveModels.map((p) => p.params.model))}.
            </span>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <label className="text-sm font-medium">Models</label>
            <button
              type="button"
              aria-label={
                catalogueHost
                  ? `Refresh from ${catalogueHost}`
                  : "Refresh model list"
              }
              title={
                catalogueHost
                  ? `Contacts ${catalogueHost} to fetch the latest model list`
                  : "Use the entered credentials to list the models available to you"
              }
              className={`cursor-pointer border-none bg-transparent p-0 ${
                canRefresh
                  ? "text-description-muted hover:text-foreground"
                  : "invisible"
              }`}
              onClick={refreshModels}
              disabled={refreshing}
            >
              {catalogueHost && (
                <span className="mr-1 text-xs">
                  Refresh from {catalogueHost}
                </span>
              )}
              <ArrowPathIcon
                className={`inline h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
            </button>
          </div>
          {refreshError && (
            <span className="text-xs whitespace-pre-wrap text-warning">
              Couldn't refresh the model list: {refreshError}
            </span>
          )}
          {catalogueHost && noModelsYet && !openRouterOff && (
            <span className="text-xs text-description-muted">
              Model list not downloaded. Refresh from {catalogueHost}, or type a
              model id.
            </span>
          )}
          {isOpenRouter && (
            <ModelInfoFreshness
              key={openRouterListFetchedAt() ?? "none"}
              onRefresh={() =>
                refreshProviderCatalogue(ideMessenger, "openrouter").then(
                  (r) => {
                    if (r.ok) setCatalogueVersion((v) => v + 1);
                    return r;
                  },
                )
              }
            />
          )}
          <ModelChecklist
            groups={groups}
            checked={checked}
            onToggle={toggle}
            isLive={modelLists.isLive}
            windows={windows}
            onWindow={(model, value) =>
              setWindows((current) => ({ ...current, [model]: value }))
            }
            factsFor={factsFor}
          />
          <div className="flex gap-2">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => setStep("credentials")}
            >
              Back
            </Button>
            <Button
              className="flex-1"
              disabled={!hasChanges}
              onClick={() => setStep(adding.length > 0 ? "useFor" : "review")}
            >
              {adding.length > 0 ? "Next" : "Review"}
            </Button>
          </div>
        </div>
      )}

      {step === "useFor" && (
        <div className="flex min-w-0 flex-col gap-3">
          <UseForStep
            models={adding}
            useFor={useFor}
            onToggle={(role) => {
              const next = new Set(useFor);
              if (next.has(role)) next.delete(role);
              else next.add(role);
              setUseForChoice(next);
            }}
            current={currentByRole}
            notCompletionModel={
              useFor.has("autocomplete")
                ? undefined
                : notACompletionModel(provider.provider, adding)
            }
          />
          <div className="flex gap-2">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => setStep("models")}
            >
              Back
            </Button>
            <Button className="flex-1" onClick={() => setStep("review")}>
              Review
            </Button>
          </div>
        </div>
      )}

      {step === "review" && (
        <div className="flex flex-col gap-3">
          <ReviewStep
            providerTitle={provider.title}
            diff={diff}
            keyPlan={describeKeyPlan(keyForRequest, provider.title)}
            connectionChange={
              connectionMoved && editing
                ? {
                    from: describeConnection(editing),
                    to: describeConnection(connection),
                    modelCount: configuredModels.length,
                  }
                : undefined
            }
            confirmedRemoval={confirmedRemoval}
            onConfirmRemoval={setConfirmedRemoval}
            account={accountForSave}
            error={error}
            warning={warning}
            useFor={
              adding.length > 0
                ? {
                    lines: USE_FOR.map(
                      ({ role, label }) =>
                        `${label}: ${useForLine(useFor.has(role), currentByRole[role], adding[0].title)}`,
                    ),
                    roles: rolesToWrite(useFor),
                  }
                : undefined
            }
            more={moreLines}
          />
          <div className="flex gap-2">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => setStep(adding.length > 0 ? "useFor" : "models")}
            >
              Back
            </Button>
            <Button
              className="flex-1"
              disabled={needsConfirm || saving || !hasChanges}
              onClick={save}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
