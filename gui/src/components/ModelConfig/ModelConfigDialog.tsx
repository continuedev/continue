import type { ToolDialectSetting } from "@continuedev/config-yaml";
import type { ModelDescription, Tool, ToolOverride } from "core";
import { parseEntryYaml } from "core/config/modelEdit/entryYaml";
import type {
  DiffLine,
  ModelBlockInfo,
} from "core/config/modelEdit/modelBlockEdit";
import {
  applyModelPatch,
  DEFAULT_ROLES,
  fieldFor,
  getPath,
  MODEL_EDIT_FIELDS,
  MODEL_ROLES,
  opsFromEntryEdit,
  pathKey,
  type EntryEditResult,
  type ModelEditField,
  type ModelEditSection,
  type ModelPatchOp,
  type TriState,
} from "core/config/modelEdit/modelEditFields";
import {
  resolvedCapability,
  resolvedValue,
  resolveModelEntry,
  valueText,
  type ModelLayers,
  type ResolvedValue,
} from "core/config/modelEdit/valueState";
import { defaultSecretName } from "core/config/providerSecretName";
import { modelSupportsNativeTools } from "core/llm/toolSupport";
import { formatPriceSource } from "core/llm/utils/priceSourceText";
import { applyToolOverrides } from "core/tools/applyToolOverrides";
import { hasConnectionTest } from "core/util/anthropicSurfaceTest";
import { bedrockExpectedModelId } from "core/llm/utils/calculateRequestCost";
import { USER_PRICE_SOURCE, userPriceOf } from "core/util/modelPrice";
import type { Suggestion } from "core/util/suggestedSettings";
import { providerRecoversText } from "core/util/toolDialectLeak";
import {
  type ComponentProps,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ContextLengthControl } from "./ContextLengthControl";
import { notSetContext } from "./modelFacts";
import { perMillion } from "./perMillion";
import { ModelOverview, restFields } from "./ModelOverview";
import { ValueState } from "./ValueState";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { BedrockConnectionTester } from "../../forms/BedrockConnectionTester";
import { FormSelect } from "../../forms/FormSelect";
import { OpenAICompatConnectionTester } from "../../forms/OpenAICompatConnectionTester";
import { useAppSelector } from "../../redux/hooks";
import { Button } from "../ui";
import {
  fieldError,
  formFromBlock,
  formToOps,
  fromInput,
  headerIsSensitive,
  mergeOps,
  overrideValue,
  SECRET_FIELDS,
  secretsToStore,
  visibleFields,
  type BoolChoice,
  type HeaderRow,
  type KeyChoice,
  type ModelForm,
  type SecretToStore,
  type ToolOverrideRow,
} from "./modelConfigForm";
import {
  chatTemplatePreview,
  DEFAULT_SYSTEM_MESSAGES,
  renderTemplatePreview,
  TEMPLATE_VARIABLES,
  type PromptTemplateKind,
} from "./templatePreview";
import {
  DIALECT_INFO,
  presetHint,
  SAMPLE_TOOL_NAME,
  toolPromptPreview,
} from "./toolPreview";
import { useFocusTrap } from "./useFocusTrap";

export type ModelConfigTab = ModelEditSection | "overview" | "advanced";
type Tab = ModelConfigTab;

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "connection", label: "Connection" },
  { id: "capabilities", label: "Capabilities" },
  { id: "generation", label: "Generation" },
  { id: "templates", label: "Templates & system message" },
  { id: "context", label: "Context & cost" },
  { id: "advanced", label: "Advanced (YAML)" },
];

const inputClass =
  "box-border w-full rounded-default border border-solid border-input-border bg-input px-2 py-1 text-xs text-input-foreground placeholder:text-input-placeholder focus:outline focus:outline-1 focus:outline-border-focus aria-[invalid=true]:border-error";

/** Which tab shows the field at this path (for jumping to an error). */
function tabOf(key: string): Tab {
  if (key === "capabilities" || key.startsWith("capabilities.")) {
    return "capabilities";
  }
  if (key === "apiKey" || key.startsWith("requestOptions.headers")) {
    return "connection";
  }
  if (key.startsWith("chatOptions.toolOverrides")) return "templates";
  const f = MODEL_EDIT_FIELDS.find((x) => pathKey(x.path) === key);
  return f?.section ?? "connection";
}

function findLoadedModel(
  byRole: Record<string, ModelDescription[] | undefined> | undefined,
  title: string,
): ModelDescription | undefined {
  for (const models of Object.values(byRole ?? {})) {
    const hit = models?.find((m) => m.title === title);
    if (hit) return hit;
  }
  return undefined;
}

/** "accessKeyId" -> "ACCESS_KEY_ID" */
function upperSnake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

interface YamlEdit extends EntryEditResult {
  /** Set when the text is not a YAML map. */
  error?: string;
}

const NO_YAML_EDIT: YamlEdit = { ops: [], refused: [] };

interface Props {
  /** The model's name in config.yaml (its title in the GUI). */
  title: string;
  onDone: () => void;
  onCancel: () => void;
  /** Open the file the model is defined in. */
  onOpenFile: () => void;
  /** The tab shown first. The Overview, unless a caller wants another. */
  initialTab?: ModelConfigTab;
}

/** Where the control that sets a key is: the element to focus after a jump. */
function controlId(key: string): string {
  if (key === "contextLength") return "context-length-number";
  if (key === "capabilities.tools") return "mc-tools";
  if (key === "capabilities.images") return "mc-images";
  return `mc-${key.replace(/\./g, "-")}`;
}

/**
 * "Configure..." for one model: view and change the settings config.yaml
 * already has for it, review the YAML change, and save it with comments and
 * every other key kept. Credentials are only ever written as secret
 * references.
 */
export function ModelConfigDialog({
  title,
  onDone,
  onCancel,
  onOpenFile,
  initialTab = "overview",
}: Props) {
  const ideMessenger = useContext(IdeMessengerContext);
  const titleId = useId();
  const config = useAppSelector((s) => s.config.config);
  const loaded = findLoadedModel(
    config.modelsByRole as Record<string, ModelDescription[]>,
    title,
  );

  const [info, setInfo] = useState<ModelBlockInfo>();
  const [loadError, setLoadError] = useState<string>();
  const [initial, setInitial] = useState<ModelForm>();
  const [form, setForm] = useState<ModelForm>();
  const [tab, setTab] = useState<Tab>(initialTab);
  /** The control to focus once its tab is shown (Set on the Overview). */
  const [jump, setJump] = useState<string>();
  /** The server was asked for its window from the Overview, and answered. */
  const [asked, setAsked] = useState<"asking" | "answered">();
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Error keys that came from the Advanced tab's text, shown there. */
  const [yamlErrorKeys, setYamlErrorKeys] = useState<Set<string>>(new Set());
  const [yamlText, setYamlText] = useState<string>();
  const [review, setReview] = useState<{
    ops: ModelPatchOp[];
    diff: DiffLine[];
    baseHash: string;
    stores: SecretToStore[];
  }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  /** What the model's own server lists for it (models/listedLimits). */
  const [listed, setListed] = useState<{
    contextLength?: number;
    note?: string;
  }>();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  // Keep Tab inside the dialog; the app's dialog container does not
  useFocusTrap(rootRef);
  useEffect(() => {
    const root = rootRef.current;
    if (root && !root.contains(document.activeElement)) root.focus();
  }, []);

  useEffect(() => {
    let live = true;
    void ideMessenger.request("config/getModelBlock", { title }).then((res) => {
      if (!live) return;
      if (res.status !== "success") {
        setLoadError(String(res.error ?? "Could not read the config."));
        return;
      }
      setInfo(res.content);
      if (res.content.editable) {
        const f = formFromBlock(res.content);
        setInitial(f);
        setForm(f);
      }
    });
    return () => {
      live = false;
    };
  }, [ideMessenger, title]);

  const ready = form !== undefined;
  useEffect(() => {
    if (ready) tabRefs.current[initialTab]?.focus();
  }, [ready, initialTab]);

  useEffect(() => {
    if (!jump) return;
    const control = rootRef.current?.querySelector<HTMLElement>(
      `[id="${controlId(jump)}"]`,
    );
    if (!control) return;
    control.focus();
    control.scrollIntoView?.({ block: "center" });
    setJump(undefined);
  }, [jump, tab]);

  // Ask the model's server what window it lists; quietly nothing when it
  // does not say or the model has no OpenAI-style listing
  useEffect(() => {
    let live = true;
    void ideMessenger
      .request("models/listedLimits", { title })
      .then((res) => {
        if (!live) return;
        if (res.status === "success" && res.content.ok && res.content.limits) {
          setListed(res.content.limits);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ideMessenger, title]);

  const yamlEdit: YamlEdit = useMemo(() => {
    if (yamlText === undefined || !info?.entry || yamlText === info.entryYaml) {
      return NO_YAML_EDIT;
    }
    const parsed = parseEntryYaml(yamlText);
    if (!parsed.ok) return { ...NO_YAML_EDIT, error: parsed.error };
    return opsFromEntryEdit(info.entry, parsed.entry);
  }, [yamlText, info]);

  const provider = String(form?.fields.provider || loaded?.provider || "");
  const modelId = String(form?.fields.model || loaded?.model || "");

  // The layers as the file has them, then with the form's changes on top:
  // every state below is what a save of this form would make true
  const context = useMemo(() => {
    const saved = info?.entry
      ? (resolveModelEntry({ entry: info.entry, ...info.layers }) ?? info.entry)
      : undefined;
    return notSetContext(provider, modelId, loaded, saved);
  }, [info, loaded, provider, modelId]);
  const layers: ModelLayers | undefined = useMemo(() => {
    if (!info?.entry || !form || !initial) return undefined;
    const built = formToOps(initial, form).ops;
    const ops = info.catalog
      ? built.filter((op) => pathKey(op.path) === "contextLength")
      : built;
    return {
      entry: applyModelPatch(info.entry, ops).entry,
      entryFile: info.file,
      ...info.layers,
    };
  }, [info, form, initial]);

  function stateOf(key: string): ResolvedValue {
    const field = fieldFor(key.split("."))!;
    const state = resolvedValue(field, layers ?? { entry: {} }, context);
    // A typed value that does not validate is not in the layers, but it is
    // still what the person set: say so, next to its error
    const typed =
      field.kind === "secretRef" || !form
        ? undefined
        : fromInput(field, form.fields[key]);
    if (typed === undefined || state.setByUser) return state;
    const text = valueText(field, typed);
    return {
      value: typed,
      valueText: text,
      sourceKind: "user",
      source: "set by you",
      setByUser: true,
      detail: text,
      sentence: `Set by you: ${text}`,
    };
  }
  /** Reset: the input goes back to empty, so the save removes the key. */
  function reset(key: string) {
    const field = fieldFor(key.split("."));
    if (!field) return;
    update(
      key,
      key === "roles" ? null : field.kind === "boolean" ? "default" : "",
    );
  }
  /** Go: open the file of the layer an inherited value comes from. */
  function goFor(state: ResolvedValue) {
    const file = state.setByUser ? undefined : state.whereSet?.file;
    return file
      ? () => ideMessenger.post("openFile", { path: file })
      : undefined;
  }
  function askServer() {
    setAsked("asking");
    void ideMessenger
      .request("models/listedLimits", { title })
      .then((res) => {
        if (res.status === "success" && res.content.ok && res.content.limits) {
          setListed(res.content.limits);
        }
      })
      .catch(() => {})
      .finally(() => setAsked("answered"));
  }

  function update(key: string, value: string | string[] | null) {
    setForm((f) => f && { ...f, fields: { ...f.fields, [key]: value } });
    setErrors(({ [key]: _gone, ...rest }) => rest);
    setReview(undefined);
  }
  function patchForm(p: Partial<ModelForm>) {
    setForm((f) => f && { ...f, ...p });
    setReview(undefined);
  }
  /** What a Test connection suggested, put in the form (reviewed before it is saved). */
  function applySuggestions(list: Suggestion[]) {
    for (const s of list) {
      if (s.key === "contextLength") update("contextLength", String(s.value));
      else if (s.key === "toolDialect") update("toolDialect", s.value);
      else patchForm({ tools: s.value });
    }
    setErrors(({ capabilities: _gone, ...rest }) => rest);
  }
  function editYaml(text: string) {
    setYamlText(text);
    setErrors((e) =>
      Object.fromEntries(
        Object.entries(e).filter(([k]) => !yamlErrorKeys.has(k)),
      ),
    );
    setYamlErrorKeys(new Set());
    setReview(undefined);
  }

  async function startReview() {
    if (!form || !initial) return;
    setNotice(undefined);
    const built = formToOps(initial, form);
    let formOps = info?.catalog
      ? built.ops.filter((op) => pathKey(op.path) === "contextLength")
      : built.ops;
    const errs = built.errors;
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      setTab(tabOf(Object.keys(errs)[0]));
      return;
    }
    if (yamlEdit.error) {
      setTab("advanced");
      setNotice(`The YAML cannot be read. ${yamlEdit.error}`);
      return;
    }
    if (yamlEdit.refused.length > 0) {
      setTab("advanced");
      setNotice(
        `Not changed here: ${yamlEdit.refused.join(", ")}. Undo these in the YAML, or use Open file.`,
      );
      return;
    }
    const merged = mergeOps(formOps, yamlEdit.ops);
    if (merged.conflicts.length > 0) {
      setTab("advanced");
      setNotice(
        `Changed both on another tab and in the YAML: ${merged.conflicts.join(", ")}. Undo one of the two.`,
      );
      return;
    }
    const ops = merged.ops;
    const stores = secretsToStore(form);
    if (ops.length === 0 && stores.length === 0) {
      setNotice("Nothing has changed.");
      return;
    }
    setBusy(true);
    try {
      const res = await ideMessenger.request("config/previewModelEdit", {
        title,
        ops,
      });
      if (res.status !== "success") {
        setNotice(String(res.error ?? "Could not check the change."));
        return;
      }
      const p = res.content;
      if (p.errors.length > 0) {
        const byPath = Object.fromEntries(
          p.errors.map((e) => [e.path.join("."), e.message]),
        );
        // An error is shown where its change was typed: the YAML text when
        // only the YAML changed anything, or when it changed that setting
        const yamlKeys = new Set(yamlEdit.ops.map((o) => pathKey(o.path)));
        const onlyYaml = formOps.length === 0;
        const inYaml = new Set(
          Object.keys(byPath).filter((k) => onlyYaml || yamlKeys.has(k)),
        );
        setErrors(byPath);
        setYamlErrorKeys(inYaml);
        const first = Object.keys(byPath)[0];
        setTab(inYaml.has(first) ? "advanced" : tabOf(first));
        return;
      }
      if (p.error) {
        setNotice(p.error);
        return;
      }
      setReview({ ops, diff: p.diff, baseHash: p.baseHash ?? "", stores });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!review || !form) return;
    setBusy(true);
    setNotice(undefined);
    try {
      // Every typed credential is stored first; if one fails, nothing is saved
      for (const secret of review.stores) {
        const stored = await ideMessenger.request("config/setSecret", {
          secretName: secret.secretName,
          value: secret.value,
          storage: secret.storage,
        });
        if (stored.status !== "success" || !stored.content.stored) {
          setNotice(
            stored.status === "success"
              ? (stored.content.error ??
                  `The ${secret.label} could not be stored.`)
              : String(
                  stored.error ?? `The ${secret.label} could not be stored.`,
                ),
          );
          return;
        }
      }
      if (review.ops.length === 0) return onDone();
      const res = await ideMessenger.request("config/saveModelEdit", {
        title,
        ops: review.ops,
        baseHash: review.baseHash,
      });
      if (res.status !== "success") {
        setNotice(String(res.error ?? "Could not save."));
        return;
      }
      if (res.content.stale) {
        setReview(undefined);
        setNotice(res.content.error);
        return;
      }
      if (res.content.errors.length > 0 || res.content.error) {
        setReview(undefined);
        setNotice(
          res.content.error ??
            res.content.errors.map((e) => e.message).join(" "),
        );
        return;
      }
      onDone();
    } finally {
      setBusy(false);
    }
  }

  function onTabKey(e: React.KeyboardEvent, index: number) {
    const last = TABS.length - 1;
    const next =
      e.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : e.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : undefined;
    if (next === undefined) return;
    e.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  }

  const errorTabs = useMemo(() => {
    const tabs = new Set<Tab>(
      Object.keys(errors).map((k) =>
        yamlErrorKeys.has(k) ? "advanced" : tabOf(k),
      ),
    );
    if (yamlEdit.error || yamlEdit.refused.length > 0) tabs.add("advanced");
    return tabs;
  }, [errors, yamlErrorKeys, yamlEdit]);

  const header = (
    <div className="flex flex-col gap-1">
      <h2 id={titleId} className="m-0 pr-6 text-base break-words">
        Configure {title}
      </h2>
      {info?.file && (
        <span className="text-2xs break-all text-description-muted">
          {info.scope === "workspace" ? "Workspace config" : "User config"}:{" "}
          <code>{info.file}</code>{" "}
          <button
            type="button"
            className="cursor-pointer border-none bg-transparent p-0 text-2xs text-link underline"
            onClick={onOpenFile}
          >
            Open file
          </button>
        </span>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (loadError || (info && !info.editable)) {
    body = (
      <>
        <p className="m-0 text-sm" role="alert">
          {loadError ?? info?.reason}
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>
            Close
          </Button>
          <Button onClick={onOpenFile}>Open file</Button>
        </div>
      </>
    );
  } else if (!form || !info) {
    body = <p className="m-0 text-sm">Loading...</p>;
  } else {
    const fieldProps = {
      form,
      errors,
      update,
      provider,
      entry: info.entry,
      stateOf,
      reset,
      goFor,
    };
    const tools = resolvedCapability(
      "tool_use",
      layers ?? { entry: {} },
      context,
    );
    const images = resolvedCapability(
      "image_input",
      layers ?? { entry: {} },
      context,
    );
    const visible = (
      [
        "connection",
        "capabilities",
        "generation",
        "templates",
        "context",
      ] as const
    ).flatMap((section) => visibleFields(section, provider, info.entry));
    const assumedWindow = (
      <AssumedWindow
        asked={asked}
        listed={listed}
        onAsk={askServer}
        onUse={(n) => update(CONTEXT_KEY, String(n))}
      />
    );
    const connectionTest = (
      <ConnectionTest
        form={form}
        loaded={loaded}
        provider={provider}
        modelId={modelId}
        title={title}
        update={update}
        applySuggestions={applySuggestions}
      />
    );
    body = (
      <>
        {review ? (
          <ReviewPanel diff={review.diff} stores={review.stores} />
        ) : info.catalog ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
            <CatalogContext
              form={form}
              update={update}
              error={errors.contextLength}
              published={loaded?.uncappedContextLength ?? loaded?.contextLength}
              capacity={
                loaded?.capacityLimit && { entry: loaded.capacityLimit, title }
              }
              source={loaded?.contextLengthSource}
              state={stateOf(CONTEXT_KEY)}
              onGo={goFor(stateOf(CONTEXT_KEY))}
            />
            <ModelOverview
              source={{
                stateOf,
                tools,
                images,
                goFor,
                // Only the window is written on a catalog entry
                editable: (key) => key === CONTEXT_KEY,
                onSet: setJump,
                onReset: reset,
              }}
              rest={restFields(visible)}
              assumedWindow={assumedWindow}
              checks={loaded?.configChecks}
            />
          </div>
        ) : (
          <>
            <div
              role="tablist"
              aria-label="Model settings"
              className="flex shrink-0 flex-wrap gap-1 border-0 border-b border-solid border-border"
            >
              {TABS.map((t, i) => (
                <button
                  key={t.id}
                  ref={(el) => {
                    tabRefs.current[t.id] = el;
                  }}
                  id={`${titleId}-tab-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  aria-controls={`${titleId}-panel-${t.id}`}
                  tabIndex={tab === t.id ? 0 : -1}
                  onClick={() => setTab(t.id)}
                  onKeyDown={(e) => onTabKey(e, i)}
                  className={`cursor-pointer border-0 border-b-2 border-solid bg-transparent px-2 py-1 text-xs text-foreground ${
                    tab === t.id
                      ? "border-b-border-focus"
                      : "border-b-transparent"
                  }`}
                >
                  {t.label}
                  {errorTabs.has(t.id) && (
                    <span className="ml-1 text-error">
                      <span aria-hidden="true">!</span>
                      <span className="sr-only"> (has errors)</span>
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div
              role="tabpanel"
              id={`${titleId}-panel-${tab}`}
              aria-labelledby={`${titleId}-tab-${tab}`}
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1"
            >
              {tab === "overview" && (
                <ModelOverview
                  source={{
                    stateOf,
                    tools,
                    images,
                    goFor,
                    onReset: reset,
                    onSet: (key) => {
                      setTab(tabOf(key));
                      setJump(key);
                    },
                  }}
                  rest={restFields(visible)}
                  assumedWindow={assumedWindow}
                  checks={loaded?.configChecks}
                >
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium">Test connection</span>
                    {connectionTest}
                  </div>
                </ModelOverview>
              )}
              {tab === "connection" && (
                <ConnectionPanel
                  {...fieldProps}
                  info={info}
                  loaded={loaded}
                  title={title}
                  modelId={modelId}
                  setKey={(key) => {
                    patchForm({ key });
                    setErrors(({ apiKey: _gone, ...rest }) => rest);
                  }}
                  setSecret={(k, choice) => {
                    patchForm({ secrets: { ...form.secrets, [k]: choice } });
                    setErrors(({ [k]: _gone, ...rest }) => rest);
                  }}
                  setHeaders={(headers) => patchForm({ headers })}
                  accountHeaders={
                    info.layers?.account
                      ? {
                          account: String(info.layers.account.name ?? ""),
                          names: Object.keys(
                            (getPath(info.layers.account, [
                              "requestOptions",
                              "headers",
                            ]) as Record<string, unknown> | undefined) ?? {},
                          ),
                        }
                      : undefined
                  }
                  connectionTest={connectionTest}
                />
              )}
              {tab === "capabilities" && (
                <CapabilitiesPanel
                  {...fieldProps}
                  loaded={loaded}
                  modelId={modelId}
                  toolsState={tools}
                  imagesState={images}
                  systemToolsForced={
                    !!config.experimental?.onlyUseSystemMessageTools
                  }
                  setTri={(p) => {
                    patchForm(p);
                    setErrors(({ capabilities: _gone, ...rest }) => rest);
                  }}
                />
              )}
              {tab === "generation" && (
                <FieldList section="generation" {...fieldProps} />
              )}
              {tab === "templates" && (
                <TemplatesPanel
                  {...fieldProps}
                  modelId={modelId}
                  tools={(config.tools ?? []) as Tool[]}
                  setOverrides={(toolOverrides) => patchForm({ toolOverrides })}
                />
              )}
              {tab === "context" && (
                <>
                  <ContextLengthControl
                    value={contextField(form)}
                    onChange={(value) => update(CONTEXT_KEY, value)}
                    error={errors.contextLength}
                    published={
                      loaded?.uncappedContextLength ?? loaded?.contextLength
                    }
                    capacity={
                      loaded?.capacityLimit && {
                        entry: loaded.capacityLimit,
                        title,
                      }
                    }
                    source={loaded?.contextLengthSource}
                    state={stateOf(CONTEXT_KEY)}
                    onGo={goFor(stateOf(CONTEXT_KEY))}
                  />
                  <ListedWindowNote
                    listed={listed}
                    form={form}
                    update={update}
                  />
                  <FieldList
                    section="context"
                    {...fieldProps}
                    only={(f) =>
                      f.path[0] !== "pricing" && f.path[0] !== "contextLength"
                    }
                  />
                  <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                    <legend className="mb-1 text-xs font-medium">
                      Price (used by budgets)
                    </legend>
                    <PriceNote
                      provider={provider}
                      model={modelId}
                      form={form}
                    />
                    <FieldList
                      section="context"
                      {...fieldProps}
                      only={(f) => f.path[0] === "pricing"}
                    />
                  </fieldset>
                </>
              )}
              {tab === "advanced" && (
                <AdvancedPanel
                  text={yamlText ?? info.entryYaml ?? ""}
                  edit={yamlEdit}
                  errors={Object.entries(errors).filter(([k]) =>
                    yamlErrorKeys.has(k),
                  )}
                  changed={
                    yamlText !== undefined && yamlText !== info.entryYaml
                  }
                  onChange={editYaml}
                  onReset={() => editYaml(info.entryYaml ?? "")}
                />
              )}
            </div>
          </>
        )}

        {notice && (
          <p className="m-0 text-xs text-warning" role="status">
            {notice}
          </p>
        )}

        <div className="flex shrink-0 justify-end gap-2">
          {review ? (
            <>
              <Button
                variant="secondary"
                onClick={() => setReview(undefined)}
                disabled={busy}
              >
                Back
              </Button>
              <Button
                onClick={save}
                disabled={busy}
                data-testid="model-config-save"
              >
                Save
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
              <Button
                onClick={startReview}
                disabled={busy}
                data-testid="model-config-review"
              >
                Review changes
              </Button>
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={!loadError && !info ? true : undefined}
      tabIndex={-1}
      className="box-border flex max-h-[95vh] min-h-0 flex-col gap-3 p-4 outline-none"
      data-testid="model-config-dialog"
    >
      {header}
      {body}
    </div>
  );
}

const CONTEXT_KEY = "contextLength";

function contextField(form: ModelForm): string {
  const raw = form.fields[CONTEXT_KEY];
  return typeof raw === "string" ? raw : "";
}

function parseTokens(
  raw: string | string[] | null | undefined,
): number | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

/**
 * What the model's own server lists for its window, with a button to use it.
 * Shown only when the server said, and not when the form already holds it.
 */
function ListedWindowNote({
  listed,
  form,
  update,
}: {
  listed?: { contextLength?: number; note?: string };
  form: ModelForm;
  update: (key: string, value: string | string[] | null) => void;
}) {
  if (!listed?.note || listed.contextLength === undefined) return null;
  const already =
    parseTokens(form.fields[CONTEXT_KEY]) === listed.contextLength;
  return (
    <div className="flex flex-col gap-1" data-testid="listed-window">
      <span className="text-2xs text-description-muted">{listed.note}</span>
      {!already && (
        <div>
          <Button
            variant="outline"
            size="sm"
            data-testid="use-listed-window"
            onClick={() => update(CONTEXT_KEY, String(listed.contextLength))}
          >
            Use {listed.contextLength.toLocaleString()} tokens
          </Button>
        </div>
      )}
    </div>
  );
}

function CatalogContext(props: {
  form: ModelForm;
  update: (key: string, value: string | string[] | null) => void;
  error?: string;
  published?: number;
  source?: ModelDescription["contextLengthSource"];
  capacity?: ComponentProps<typeof ContextLengthControl>["capacity"];
  state?: ResolvedValue;
  onGo?: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm">
        This model is used from the catalog (<code>from:</code> in this config).
        Other settings stay in models.yaml. The context length set here is
        written on this entry and overrides the catalog.
      </p>
      <ContextLengthControl
        value={contextField(props.form)}
        onChange={(value) => props.update(CONTEXT_KEY, value)}
        error={props.error}
        published={props.published}
        capacity={props.capacity}
        source={props.source}
        state={props.state}
        onGo={props.onGo}
      />
    </div>
  );
}

/**
 * Under the Overview's window row when the size is only assumed: ask the
 * model's server what it lists (the question the dialog asks on opening),
 * and offer to use the answer.
 */
function AssumedWindow({
  asked,
  listed,
  onAsk,
  onUse,
}: {
  asked?: "asking" | "answered";
  listed?: { contextLength?: number; note?: string };
  onAsk: () => void;
  onUse: (tokens: number) => void;
}) {
  const reported = listed?.contextLength;
  return (
    <div className="flex flex-col gap-1" data-testid="assumed-window">
      <span className="text-2xs text-description-muted">
        Set the real size, or ask the server.
      </span>
      <div className="flex flex-wrap items-center gap-x-2">
        <Button
          variant="outline"
          size="sm"
          disabled={asked === "asking"}
          data-testid="ask-server-window"
          onClick={onAsk}
        >
          {asked === "asking" ? "Asking..." : "Ask the server"}
        </Button>
        {reported !== undefined && (
          <Button
            variant="outline"
            size="sm"
            data-testid="use-reported-window"
            onClick={() => onUse(reported)}
          >
            Use {reported.toLocaleString()} tokens
          </Button>
        )}
      </div>
      {asked === "answered" && (
        <span className="text-2xs text-description-muted" role="status">
          {reported !== undefined
            ? (listed?.note ??
              `The server lists ${reported.toLocaleString()} tokens.`)
            : "The server did not say how large its window is."}
        </span>
      )}
    </div>
  );
}

interface FieldProps {
  form: ModelForm;
  errors: Record<string, string>;
  update: (key: string, value: string | string[] | null) => void;
  provider: string;
  entry?: Record<string, unknown>;
  /** The value state of a field, with the form's changes applied. */
  stateOf: (key: string) => ResolvedValue;
  /** Empty the input, so a save removes the key. */
  reset: (key: string) => void;
  /** Opens the layer an inherited value comes from, when there is a way to. */
  goFor: (state: ResolvedValue) => (() => void) | undefined;
}

function FieldList({
  section,
  only,
  ...props
}: FieldProps & {
  section: ModelEditSection;
  only?: (f: ModelEditField) => boolean;
}) {
  const fields = visibleFields(section, props.provider, props.entry).filter(
    (f) =>
      pathKey(f.path) !== "roles" &&
      pathKey(f.path) !== "toolDialect" &&
      (!only || only(f)),
  );
  return (
    <>
      {fields.map((f) => (
        <FieldInput key={pathKey(f.path)} field={f} {...props} />
      ))}
    </>
  );
}

function FieldInput({
  field,
  form,
  errors,
  update,
  placeholder,
  stateOf,
  reset,
  goFor,
}: FieldProps & { field: ModelEditField; placeholder?: string }) {
  const key = pathKey(field.path);
  const id = `mc-${key.replace(/\./g, "-")}`;
  const value = form.fields[key];
  const error = errors[key] ?? fieldError(field, value);
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const stateId = `${id}-state`;
  const state = stateOf(key);
  const described = [stateId, error ? errorId : "", field.help ? helpId : ""]
    .filter(Boolean)
    .join(" ");
  // The empty choice: the line under the control says what it means
  const emptyText = state.valueText
    ? `Not set (${state.valueText})`
    : "Not set";
  const common = {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": described,
  } as const;

  let control: React.ReactNode;
  if (field.kind === "boolean") {
    control = (
      <FormSelect
        {...common}
        className="box-border text-xs"
        value={(value as BoolChoice) ?? "default"}
        onChange={(e) => update(key, e.target.value)}
      >
        <option value="default">{emptyText}</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </FormSelect>
    );
  } else if (field.kind === "enum") {
    control = (
      <FormSelect
        {...common}
        className="box-border text-xs"
        value={(value as string) ?? ""}
        onChange={(e) => update(key, e.target.value)}
      >
        <option value="">{emptyText}</option>
        {field.options?.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </FormSelect>
    );
  } else if (field.kind === "list" || field.kind === "multiline") {
    const multiline = field.kind === "multiline";
    control = (
      <textarea
        {...common}
        rows={multiline ? 4 : 2}
        spellCheck={multiline ? undefined : false}
        className={`${inputClass} ${multiline ? "font-mono" : ""}`}
        value={(value as string) ?? ""}
        placeholder={placeholder ?? emptyText}
        onChange={(e) => update(key, e.target.value)}
      />
    );
  } else {
    control = (
      <input
        {...common}
        type="text"
        inputMode={field.kind === "number" ? "decimal" : undefined}
        className={inputClass}
        value={(value as string) ?? ""}
        placeholder={placeholder ?? emptyText}
        onChange={(e) => update(key, e.target.value)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {field.label}
      </label>
      {control}
      <ValueState
        id={stateId}
        testId={`${id}-state`}
        state={state}
        label={field.label}
        // A required key cannot be removed, only changed
        onReset={field.required ? undefined : () => reset(key)}
        onGo={goFor(state)}
      />
      {field.help && (
        <span id={helpId} className="text-2xs text-description-muted">
          {field.help}
        </span>
      )}
      {error && (
        <span id={errorId} className="text-2xs text-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function ConnectionPanel(
  props: FieldProps & {
    info: ModelBlockInfo;
    loaded?: ModelDescription;
    title: string;
    modelId: string;
    setKey: (k: KeyChoice) => void;
    setSecret: (key: string, k: KeyChoice) => void;
    setHeaders: (h: HeaderRow[]) => void;
    /** Headers the provider account sends, by name. */
    accountHeaders?: { account: string; names: string[] };
    connectionTest: React.ReactNode;
  },
) {
  const { form, info, provider } = props;
  const connection = info.entry?.connection;
  const secretFields = SECRET_FIELDS.filter(
    (f) =>
      !f.providers ||
      f.providers.includes(provider) ||
      getPath(info.entry, f.path) !== undefined,
  );

  return (
    <>
      {typeof connection === "string" && (
        <p className="m-0 text-xs text-description-muted">
          Connection settings come from the provider account{" "}
          <code>{connection}</code>. A value set here applies to this model only
          and wins over the account's.
        </p>
      )}
      <FieldList section="connection" {...props} />
      <KeyEditor
        label="API key"
        noun="key"
        state={info.credentials?.apiKey ?? { state: "none" }}
        defaultName={defaultSecretName(provider)}
        choice={form.key}
        error={props.errors.apiKey}
        onChange={props.setKey}
        notSet={props.stateOf("apiKey").sentence}
        id="mc-apiKey"
      />
      {secretFields.map((f) => {
        const k = pathKey(f.path);
        const name = f.path[f.path.length - 1];
        return (
          <KeyEditor
            key={k}
            label={f.label}
            noun="value"
            help={f.help}
            state={info.credentials?.env[name] ?? { state: "none" }}
            defaultName={`${upperSnake(provider || "aws").replace(/-/g, "_")}_${upperSnake(name)}`}
            choice={form.secrets[k] ?? { mode: "keep" }}
            error={props.errors[k]}
            onChange={(c) => props.setSecret(k, c)}
            notSet={props.stateOf(k).sentence}
            id={`mc-${k.replace(/\./g, "-")}`}
          />
        );
      })}
      <HeadersEditor
        rows={form.headers}
        errors={props.errors}
        onChange={props.setHeaders}
        account={props.accountHeaders}
      />
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium">Test connection</span>
        {props.connectionTest}
      </div>
    </>
  );
}

/**
 * "Test connection" with the values in the form, before they are saved. The
 * Connection tab and the Overview both show it.
 */
function ConnectionTest({
  form,
  loaded,
  provider,
  modelId,
  title,
  update,
  applySuggestions,
}: {
  form: ModelForm;
  loaded?: ModelDescription;
  provider: string;
  modelId: string;
  title: string;
  update: (key: string, value: string | string[] | null) => void;
  applySuggestions: (list: Suggestion[]) => void;
}) {
  const props = { update, applySuggestions };
  const apiBase = String(form.fields.apiBase || "") || undefined;
  const typedKey =
    form.key.mode === "secret" && form.key.value ? form.key.value : undefined;
  // The key the loaded model already uses; an unresolved reference is no key.
  const loadedKey =
    loaded?.apiKey && !loaded.apiKey.includes("${{")
      ? loaded.apiKey
      : undefined;
  const isBedrock = provider === "bedrock" || provider === "bedrock-mantle";
  return (
    <>
      {isBedrock ? (
        <BedrockConnectionTester
          connection={
            Object.fromEntries(
              Object.entries({
                region: form.fields["env.region"],
                profile: form.fields["env.profile"],
                apiBase,
                ...(provider === "bedrock-mantle"
                  ? { endpoint: "mantle" }
                  : {}),
              }).filter(([, v]) => typeof v === "string" && v !== ""),
            ) as Record<string, string>
          }
          model={modelId}
          canTest={!!modelId}
          onModelsLoaded={() => {}}
        />
      ) : hasConnectionTest(provider) ? (
        <OpenAICompatConnectionTester
          provider={provider}
          apiBase={apiBase}
          apiKey={typedKey ?? loadedKey}
          model={modelId}
          modelTitle={title}
          canTest={!!provider}
          onUseContextLength={(n) => props.update("contextLength", String(n))}
          current={{
            contextLength: parseTokens(form.fields[CONTEXT_KEY]),
            toolDialect: String(form.fields.toolDialect ?? ""),
            tools: form.tools,
          }}
          onApplySuggestions={props.applySuggestions}
        />
      ) : (
        <span className="text-2xs text-description-muted">
          Not available for {provider || "this provider"} yet. Uses the values
          above before they are saved.
        </span>
      )}
    </>
  );
}

function KeyEditor({
  label,
  noun,
  help,
  state,
  defaultName,
  choice,
  error,
  onChange,
  notSet,
  id,
}: {
  /** What an absent key means, as a "Not set: ..." sentence. */
  notSet: string;
  /** On the first choice, so the Overview can move focus here. */
  id: string;
  label: string;
  /** What the secret holds, in the texts: "key" for an API key, else "value". */
  noun: "key" | "value";
  help?: string;
  state: NonNullable<ModelBlockInfo["credentials"]>["apiKey"];
  defaultName: string;
  choice: KeyChoice;
  error?: string;
  onChange: (k: KeyChoice) => void;
}) {
  const groupId = useId();
  const current =
    state.state === "secret"
      ? `Stored as the secret ${state.secretName}.`
      : state.state === "plaintext"
        ? "Written in plain text in config.yaml (hidden here). Move it to a secret so it is not in the file."
        : state.state === "template"
          ? `Read from ${state.text}.`
          : notSet;
  const secretChoice = (): KeyChoice => ({
    mode: "secret",
    secretName: state.state === "secret" ? state.secretName : defaultName,
    value: "",
    storage: "secure",
  });
  return (
    <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
      <legend className="mb-1 text-xs font-medium">{label}</legend>
      <span
        className={`text-2xs ${state.state === "plaintext" ? "text-warning" : "text-description-muted"}`}
      >
        {current}
        {help ? ` ${help}` : ""}
      </span>
      <div
        className="flex flex-wrap gap-3 text-xs"
        role="radiogroup"
        aria-label={label}
      >
        {(
          [
            ["keep", "Keep as it is"],
            ["secret", "Use a secret"],
            ["remove", "Remove"],
          ] as const
        ).map(([mode, text]) => (
          <label key={mode} className="flex items-center gap-1">
            <input
              type="radio"
              id={mode === "keep" ? id : undefined}
              name={`${groupId}-key`}
              checked={choice.mode === mode}
              onChange={() =>
                onChange(mode === "secret" ? secretChoice() : { mode })
              }
            />
            {text}
          </label>
        ))}
      </div>
      {choice.mode === "secret" && (
        <div className="flex flex-col gap-2 pl-4">
          <label className="flex flex-col gap-1 text-xs">
            Secret name
            <input
              className={inputClass}
              value={choice.secretName}
              aria-invalid={error ? true : undefined}
              onChange={(e) =>
                onChange({ ...choice, secretName: e.target.value })
              }
            />
          </label>
          <span className="text-2xs text-description-muted">
            config.yaml gets{" "}
            <code>{`\${{ secrets.${choice.secretName || "NAME"} }}`}</code>,
            never the {noun}.
          </span>
          <label className="flex flex-col gap-1 text-xs">
            New {noun === "key" ? "key value" : "value"} (leave empty if this
            secret is already set)
            <input
              type="password"
              autoComplete="off"
              className={inputClass}
              value={choice.value}
              onChange={(e) => onChange({ ...choice, value: e.target.value })}
            />
          </label>
          {choice.value && (
            <label className="flex flex-col gap-1 text-xs">
              Keep the {noun} in
              <FormSelect
                className="box-border text-xs"
                value={choice.storage}
                onChange={(e) =>
                  onChange({
                    ...choice,
                    storage: e.target.value as "secure" | "env",
                  })
                }
              >
                <option value="secure">Secure storage (this machine)</option>
                <option value="env">~/.continuous/.env (plain text)</option>
              </FormSelect>
            </label>
          )}
        </div>
      )}
      {error && (
        <span className="text-2xs text-error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

function HeadersEditor({
  rows,
  errors,
  onChange,
  account,
}: {
  rows: HeaderRow[];
  errors: Record<string, string>;
  onChange: (rows: HeaderRow[]) => void;
  account?: { account: string; names: string[] };
}) {
  const set = (id: string, p: Partial<HeaderRow>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const inherited = account && account.names.length > 0 ? account : undefined;
  return (
    <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
      <legend className="mb-1 text-xs font-medium">Request headers</legend>
      {rows.length === 0 && (
        <span
          className="text-2xs text-description-muted"
          data-testid="mc-headers-state"
        >
          {inherited
            ? `Not set: ${inherited.names.join(", ")} from the account ${inherited.account}`
            : "Not set: none"}
        </span>
      )}
      {rows.map((r) => {
        const sensitive = !!r.withheld || headerIsSensitive(r.name);
        const error =
          errors[`requestOptions.headers.${r.name.trim()}`] ??
          errors[`requestOptions.headers.${r.id}`];
        return (
          <div key={r.id} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1">
              <input
                aria-label="Header name"
                className={`${inputClass} w-2/5`}
                value={r.name}
                disabled={!!r.withheld}
                onChange={(e) => set(r.id, { name: e.target.value })}
              />
              <input
                aria-label={`Value of ${r.name || "header"}`}
                aria-invalid={error ? true : undefined}
                className={inputClass}
                value={r.value}
                placeholder={
                  r.withheld
                    ? r.withheld.state === "secret"
                      ? `\${{ secrets.${r.withheld.secretName} }} (kept)`
                      : "hidden (kept unless you type a secret reference)"
                    : sensitive
                      ? "${{ secrets.NAME }}"
                      : undefined
                }
                onChange={(e) => set(r.id, { value: e.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove header ${r.name}`}
                onClick={() => onChange(rows.filter((x) => x.id !== r.id))}
              >
                Remove
              </Button>
            </div>
            {error && (
              <span className="text-2xs text-error" role="alert">
                {error}
              </span>
            )}
          </div>
        );
      })}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            onChange([
              ...rows,
              { id: `new${Date.now()}${rows.length}`, name: "", value: "" },
            ])
          }
        >
          Add header
        </Button>
      </div>
    </fieldset>
  );
}

const TRI_LABEL: Record<TriState, string> = {
  auto: "Auto-detect",
  on: "Yes",
  off: "No",
};

function CapabilitiesPanel(
  props: FieldProps & {
    loaded?: ModelDescription;
    modelId: string;
    toolsState: ResolvedValue;
    imagesState: ResolvedValue;
    systemToolsForced: boolean;
    setTri: (p: Partial<Pick<ModelForm, "tools" | "images">>) => void;
  },
) {
  const { form, errors, update, loaded, modelId, provider } = props;
  const groupId = useId();
  const roles = form.fields.roles as string[] | null;
  const dialect = (form.fields.toolDialect as string) || "auto";
  const info = DIALECT_INFO[dialect as ToolDialectSetting];
  const detectedNative = loaded
    ? modelSupportsNativeTools({
        ...loaded,
        capabilities: { ...loaded.capabilities, tools: undefined },
      })
    : undefined;
  const effectiveNative = props.systemToolsForced
    ? false
    : form.tools === "auto"
      ? (detectedNative ?? true)
      : form.tools === "on";
  const hint = presetHint(modelId);
  const rolesError = errors.roles;

  return (
    <>
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-xs font-medium">Roles</legend>
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            id="mc-roles"
            checked={roles === null}
            onChange={(e) =>
              update("roles", e.target.checked ? null : [...DEFAULT_ROLES])
            }
          />
          Not set ({DEFAULT_ROLES.join(", ")})
        </label>
        <ValueState
          testId="mc-roles-state"
          state={props.stateOf("roles")}
          label="Roles"
          onReset={() => props.reset("roles")}
          onGo={props.goFor(props.stateOf("roles"))}
        />
        {roles !== null && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 pl-4 text-xs">
            {MODEL_ROLES.map((r) => (
              <label key={r} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={roles.includes(r)}
                  onChange={(e) =>
                    update(
                      "roles",
                      e.target.checked
                        ? [...roles, r]
                        : roles.filter((x) => x !== r),
                    )
                  }
                />
                {r}
              </label>
            ))}
          </div>
        )}
        {(rolesError || (roles && roles.length === 0)) && (
          <span className="text-2xs text-error" role="alert">
            {rolesError ??
              "Pick at least one role, or go back to the default roles."}
          </span>
        )}
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-xs font-medium">
          How tools are sent (prompt style)
        </legend>
        <div
          className="flex flex-wrap gap-3 text-xs"
          role="radiogroup"
          aria-label="How tools are sent"
        >
          {(
            [
              ["auto", "Auto-detect"],
              ["on", "Native tool calls"],
              ["off", "Described in the system message"],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-1">
              <input
                type="radio"
                id={v === "auto" ? "mc-tools" : undefined}
                name={`${groupId}-tools`}
                checked={form.tools === v}
                onChange={() => props.setTri({ tools: v })}
              />
              {label}
              {v === "auto" && detectedNative !== undefined && (
                <span className="text-description-muted">
                  ({detectedNative ? "native" : "system message"})
                </span>
              )}
            </label>
          ))}
        </div>
        <ValueState
          testId="mc-tools-state"
          state={props.toolsState}
          label="How tools are sent"
          onGo={props.goFor(props.toolsState)}
        />
        {props.systemToolsForced && (
          <span className="text-2xs text-warning">
            "Only use system message tools" is on in settings, so every model
            gets its tools in the system message.
          </span>
        )}
        {hint && (
          <span
            className="text-2xs text-description-muted"
            data-testid="preset-hint"
          >
            Known family {hint.label}: asks for {hint.style}. {hint.evidence}
          </span>
        )}
        <Preview
          label={
            effectiveNative
              ? `Sent as an API tool definition (${SAMPLE_TOOL_NAME} shown):`
              : `Added to the system message (${SAMPLE_TOOL_NAME} shown):`
          }
          text={toolPromptPreview(effectiveNative ? "native" : "systemMessage")}
          testId="tool-prompt-preview"
        />
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-xs font-medium">Image input</legend>
        <div
          className="flex flex-wrap gap-3 text-xs"
          role="radiogroup"
          aria-label="Image input"
        >
          {(["auto", "on", "off"] as const).map((v) => (
            <label key={v} className="flex items-center gap-1">
              <input
                type="radio"
                id={v === "auto" ? "mc-images" : undefined}
                name={`${groupId}-images`}
                checked={form.images === v}
                onChange={() => props.setTri({ images: v })}
              />
              {TRI_LABEL[v]}
            </label>
          ))}
        </div>
        <ValueState
          testId="mc-images-state"
          state={props.imagesState}
          label="Image input"
          onGo={props.goFor(props.imagesState)}
        />
      </fieldset>
      {(form.tools !== "auto" || form.images !== "auto") && (
        <div className="flex flex-wrap items-baseline gap-x-2 text-2xs">
          <span className="text-description-muted">
            The two choices above are one list in the file (capabilities).
          </span>
          <button
            type="button"
            className="cursor-pointer border-none bg-transparent p-0 text-2xs text-link underline"
            onClick={() => props.setTri({ tools: "auto", images: "auto" })}
          >
            Reset both
          </button>
        </div>
      )}
      {errors.capabilities && (
        <span className="text-2xs text-error" role="alert">
          {errors.capabilities}
        </span>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor="mc-toolDialect" className="text-xs font-medium">
          Tool calls written as text (tool dialect)
        </label>
        <FormSelect
          id="mc-toolDialect"
          className="box-border text-xs"
          value={(form.fields.toolDialect as string) ?? ""}
          aria-describedby="mc-toolDialect-state mc-toolDialect-summary"
          onChange={(e) => update("toolDialect", e.target.value)}
        >
          <option value="">Not set (auto)</option>
          {Object.entries(DIALECT_INFO)
            .filter(([v]) => v !== "auto")
            .map(([v, d]) => (
              <option key={v} value={v}>
                {d.label} ({v})
              </option>
            ))}
        </FormSelect>
        <ValueState
          id="mc-toolDialect-state"
          testId="mc-toolDialect-state"
          state={props.stateOf("toolDialect")}
          label="Tool calls written as text"
          onReset={() => props.reset("toolDialect")}
          onGo={props.goFor(props.stateOf("toolDialect"))}
        />
        <span
          id="mc-toolDialect-summary"
          className="text-2xs text-description-muted"
        >
          {info?.summary}
          {hint?.recoverWith && hint.recoverWith !== dialect
            ? ` This family's text calls are read with ${hint.recoverWith}.`
            : ""}
        </span>
        {provider && !providerRecoversText(provider) && dialect !== "auto" && (
          <span className="text-2xs text-warning">
            {provider} requests are not read for text calls in the IDE, so this
            setting has no effect there.
          </span>
        )}
        {info?.sample && (
          <Preview
            label={`A reply in this form runs ${SAMPLE_TOOL_NAME}:`}
            text={info.sample}
            testId="tool-dialect-preview"
          />
        )}
        {errors.toolDialect && (
          <span className="text-2xs text-error" role="alert">
            {errors.toolDialect}
          </span>
        )}
      </div>
    </>
  );
}

const SYSTEM_MESSAGE_KEYS = [
  ["chatOptions.baseSystemMessage", "Chat"],
  ["chatOptions.baseAgentSystemMessage", "Agent"],
  ["chatOptions.basePlanSystemMessage", "Plan"],
] as const;

const PROMPT_TEMPLATE_KINDS: PromptTemplateKind[] = [
  "edit",
  "apply",
  "autocomplete",
];

function TemplatesPanel(
  props: FieldProps & {
    modelId: string;
    tools: Tool[];
    setOverrides: (rows: ToolOverrideRow[]) => void;
  },
) {
  const { form, provider, modelId } = props;
  const [mode, setMode] = useState<(typeof SYSTEM_MESSAGE_KEYS)[number][0]>(
    "chatOptions.baseSystemMessage",
  );
  const fieldOf = (key: string) =>
    MODEL_EDIT_FIELDS.find((f) => pathKey(f.path) === key)!;
  const typed = (key: string) => {
    const v = form.fields[key];
    return typeof v === "string" && v.trim() ? v : undefined;
  };
  const chatTemplate = typed("promptTemplates.chat");
  const rendered = chatTemplatePreview(modelId, provider, chatTemplate);
  const previewId = useId();

  return (
    <>
      <p className="m-0 text-2xs text-description-muted">
        What this model is told before your message. An empty field uses the
        built-in text, shown greyed. Rules and tool instructions are added after
        the system message.
      </p>
      {SYSTEM_MESSAGE_KEYS.map(([key]) => (
        <FieldInput
          key={key}
          field={fieldOf(key)}
          {...props}
          placeholder={DEFAULT_SYSTEM_MESSAGES[key]}
        />
      ))}
      <div className="flex flex-col gap-1">
        <label htmlFor={previewId} className="text-2xs text-description-muted">
          Preview the system message for
        </label>
        <FormSelect
          id={previewId}
          className="box-border text-xs"
          value={mode}
          onChange={(e) => setMode(e.target.value as typeof mode)}
        >
          {SYSTEM_MESSAGE_KEYS.map(([key, label]) => (
            <option key={key} value={key}>
              {label} mode
            </option>
          ))}
        </FormSelect>
        <Preview
          label={
            typed(mode)
              ? "Sent first, as you wrote it:"
              : "Sent first (the built-in text):"
          }
          text={typed(mode) ?? DEFAULT_SYSTEM_MESSAGES[mode]}
          testId="system-message-preview"
        />
      </div>

      <FieldInput field={fieldOf("promptTemplates.chat")} {...props} />
      {rendered.text !== undefined ? (
        <Preview
          label="A short conversation as this template sends it:"
          text={rendered.text}
          testId="chat-template-preview"
        />
      ) : (
        <span
          className="text-2xs text-description-muted"
          data-testid="chat-template-preview"
        >
          {provider || "This provider"} sends chat messages and the server
          applies the model's own template, so nothing is templated here.
        </span>
      )}

      {PROMPT_TEMPLATE_KINDS.map((kind) => {
        const key = `promptTemplates.${kind}`;
        const value = typed(key);
        const result = value ? renderTemplatePreview(kind, value) : undefined;
        return (
          <div key={kind} className="flex flex-col gap-1">
            <FieldInput field={fieldOf(key)} {...props} />
            <span className="text-2xs text-description-muted">
              Handlebars. Filled in:{" "}
              {Object.keys(TEMPLATE_VARIABLES[kind])
                .map((v) => `{{{${v}}}}`)
                .join(", ")}
              .
            </span>
            {result?.error && (
              <span className="text-2xs text-warning">
                This template does not compile: {result.error}
              </span>
            )}
            {result && result.unknown.length > 0 && (
              <span className="text-2xs text-warning">
                Never filled in, so empty: {result.unknown.join(", ")}.
              </span>
            )}
            {result?.text !== undefined && (
              <Preview
                label="With sample values:"
                text={result.text}
                testId={`${kind}-template-preview`}
              />
            )}
          </div>
        );
      })}

      <ToolOverridesEditor
        rows={form.toolOverrides}
        tools={props.tools}
        errors={props.errors}
        onChange={props.setOverrides}
      />
    </>
  );
}

function ToolOverridesEditor({
  rows,
  tools,
  errors,
  onChange,
}: {
  rows: ToolOverrideRow[];
  tools: Tool[];
  errors: Record<string, string>;
  onChange: (rows: ToolOverrideRow[]) => void;
}) {
  const set = (id: string, p: Partial<ToolOverrideRow>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const names = [
    ...new Set([
      ...tools.map((t) => t.function.name),
      ...rows.map((r) => r.tool).filter(Boolean),
    ]),
  ].sort();
  const byName = new Map(tools.map((t) => [t.function.name, t]));
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-xs font-medium">Tool overrides</legend>
      <span className="text-2xs text-description-muted">
        Describe a tool differently to this model, or turn it off for this model
        only. Other override settings written in the file are kept.
      </span>
      {rows.length === 0 && (
        <span
          className="text-2xs text-description-muted"
          data-testid="mc-toolOverrides-state"
        >
          Not set: none, each tool keeps its own description
        </span>
      )}
      {rows.map((r, i) => {
        const tool = byName.get(r.tool);
        const error =
          errors[`chatOptions.toolOverrides.${r.tool.trim()}`] ??
          errors[`chatOptions.toolOverrides.${r.id}`];
        const value = overrideValue(r);
        const effective =
          tool &&
          applyToolOverrides(
            [tool],
            value ? [{ ...value, name: r.tool } as ToolOverride] : [],
          ).tools[0];
        const n = i + 1;
        return (
          <div
            key={r.id}
            className="flex flex-col gap-1 border-0 border-l-2 border-solid border-border pl-2"
          >
            <label className="flex flex-col gap-1 text-xs">
              Tool (override {n})
              <FormSelect
                className="box-border text-xs"
                value={r.tool}
                aria-invalid={error ? true : undefined}
                onChange={(e) => set(r.id, { tool: e.target.value })}
              >
                <option value="">Choose a tool</option>
                {names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </FormSelect>
            </label>
            <label className="flex items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={r.disabled}
                onChange={(e) => set(r.id, { disabled: e.target.checked })}
              />
              Turn this tool off for this model
            </label>
            {!r.disabled && (
              <label className="flex flex-col gap-1 text-xs">
                Description sent to the model
                <textarea
                  rows={2}
                  className={inputClass}
                  value={r.description}
                  placeholder={tool?.function.description ?? ""}
                  onChange={(e) => set(r.id, { description: e.target.value })}
                />
              </label>
            )}
            {r.tool && (
              <Preview
                label="What the model gets:"
                text={
                  r.disabled
                    ? `${r.tool} is not offered to this model.`
                    : effective
                      ? `${effective.function.name}: ${effective.function.description ?? ""}`
                      : `${r.tool}: ${r.description || "(not a tool this config loads)"}`
                }
                testId="tool-override-preview"
              />
            )}
            <div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove override ${n}${r.tool ? ` (${r.tool})` : ""}`}
                onClick={() => onChange(rows.filter((x) => x.id !== r.id))}
              >
                Remove
              </Button>
            </div>
            {error && (
              <span className="text-2xs text-error" role="alert">
                {error}
              </span>
            )}
          </div>
        );
      })}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            onChange([
              ...rows,
              {
                id: `new${Date.now()}${rows.length}`,
                tool: "",
                description: "",
                disabled: false,
              },
            ])
          }
        >
          Add tool override
        </Button>
      </div>
    </fieldset>
  );
}

function AdvancedPanel({
  text,
  edit,
  errors,
  changed,
  onChange,
  onReset,
}: {
  text: string;
  edit: YamlEdit;
  errors: [string, string][];
  changed: boolean;
  onChange: (text: string) => void;
  onReset: () => void;
}) {
  const id = useId();
  const problem = !!edit.error || edit.refused.length > 0 || errors.length > 0;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        This model's entry as YAML
      </label>
      <textarea
        id={id}
        rows={16}
        spellCheck={false}
        className={`${inputClass} font-mono`}
        value={text}
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-help${problem ? ` ${id}-problems` : ""}`}
        onChange={(e) => onChange(e.target.value)}
        data-testid="model-config-yaml"
      />
      <span id={`${id}-help`} className="text-2xs text-description-muted">
        Credentials show as ••••••: leave them as they are to keep them.
        Reviewed and saved like the other tabs: the settings the other tabs
        manage can change here, the file keeps its own comments and layout, and
        a comment typed here is not written. For anything else, use Open file.
      </span>
      {problem && (
        <div id={`${id}-problems`} role="alert" className="flex flex-col gap-1">
          {edit.error && (
            <span className="text-2xs text-error">
              Cannot read this YAML. {edit.error}
            </span>
          )}
          {edit.refused.length > 0 && (
            <span className="text-2xs text-error">
              Not changed here: {edit.refused.join(", ")}. Undo these, or use
              Open file.
            </span>
          )}
          {errors.map(([k, message]) => (
            <span key={k} className="text-2xs text-error">
              {k}: {message}
            </span>
          ))}
        </div>
      )}
      {changed && !edit.error && (
        <span className="text-2xs text-description-muted" role="status">
          {edit.ops.length === 1
            ? "1 setting changed here."
            : `${edit.ops.length} settings changed here.`}
        </span>
      )}
      {changed && (
        <div>
          <Button variant="outline" size="sm" onClick={onReset}>
            Undo YAML edits
          </Button>
        </div>
      )}
    </div>
  );
}

function Preview({
  label,
  text,
  testId,
}: {
  label: string;
  text: string;
  testId: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-2xs text-description-muted">
        {label}
      </span>
      <pre
        aria-labelledby={id}
        tabIndex={0}
        data-testid={testId}
        className="m-0 max-h-40 overflow-auto rounded-default bg-editor p-2 text-2xs whitespace-pre-wrap"
      >
        {text}
      </pre>
    </div>
  );
}

function usd(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

/** A price field's input as a number, or undefined when empty or not a number. */
function rateOf(input: string | string[] | null | undefined) {
  if (typeof input !== "string" || input.trim() === "") return undefined;
  const n = Number(input.trim());
  return Number.isFinite(n) ? n : undefined;
}

function PriceNote({
  provider,
  model,
  form,
}: {
  provider: string;
  model: string;
  form: ModelForm;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const own = userPriceOf({
    pricing: {
      input: rateOf(form.fields["pricing.input"]),
      output: rateOf(form.fields["pricing.output"]),
      cacheRead: rateOf(form.fields["pricing.cacheRead"]),
      cacheWrite: rateOf(form.fields["pricing.cacheWrite"]),
    },
  });
  // Priced as the ID the requests will send
  const text = (key: string) => {
    const value = form.fields[key];
    return typeof value === "string" && value ? value : undefined;
  };
  const sentModelId = bedrockExpectedModelId({
    provider,
    model,
    crossRegionInference: text("env.crossRegionInference"),
    region: text("env.region"),
  });
  const per = (input: number, output: number) =>
    perMillion(
      { input, output },
      { provider, model, sentModelId },
      { userPrice: own },
    );
  const inPrice = per(1, 0);
  const outPrice = per(0, 1);
  const known = inPrice.amount !== "unknown" && outPrice.amount !== "unknown";
  return (
    <div className="flex flex-col gap-1" data-testid="price-note">
      {known ? (
        <span className="text-2xs">
          ${usd(inPrice.amount as number)} in / $
          {usd(outPrice.amount as number)} out per million tokens
          {own
            ? `, from ${USER_PRICE_SOURCE}. Budgets and cost use it ahead of any price table`
            : inPrice.priceSource
              ? `. ${formatPriceSource(inPrice.priceSource)}`
              : inPrice.estimate
                ? `, from ${inPrice.estimate.source} as of ${inPrice.estimate.fetchedAt.slice(0, 10)}`
                : ", from the built-in price table"}
          .
          {own &&
            ` Cache reads $${usd(own.cacheRead ?? own.input)}, cache writes $${usd(own.cacheWrite ?? own.input)}.`}
          {!own && inPrice.priceSource?.kind === "community" && (
            <>
              {" "}
              A dollar budget (<code>--max-budget-usd</code>) is held on this
              estimate only with <code>--budget-allow-unpriced</code>.
            </>
          )}
        </span>
      ) : (
        <span className="text-2xs text-description-muted">
          No price is known for {provider || "?"}/{model || "?"}, so a dollar
          budget (<code>--max-budget-usd</code>) refuses to run on it and cost
          shows as unknown. Enter its input and output price below (zero for a
          model on your own hardware) to use budgets with it.
          {provider === "openrouter" && (
            <>
              {" "}
              <button
                type="button"
                className="cursor-pointer border-none bg-transparent p-0 text-2xs text-link underline"
                onClick={() =>
                  ideMessenger.post("openUrl", "https://openrouter.ai/models")
                }
              >
                See OpenRouter's prices
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

function ReviewPanel({
  diff,
  stores,
}: {
  diff: DiffLine[];
  stores: SecretToStore[];
}) {
  return (
    <div
      className="flex flex-col gap-2"
      data-testid="model-config-review-panel"
    >
      <h3 className="m-0 text-sm">Review the change to config.yaml</h3>
      {stores.map((s) => (
        <p key={s.label} className="m-0 text-xs">
          The {s.label === "API key" ? "key" : s.label} is stored as{" "}
          <code>{s.secretName}</code> in{" "}
          {s.storage === "secure" ? "secure storage" : "~/.continuous/.env"},
          not in config.yaml.
        </p>
      ))}
      {diff.length === 0 ? (
        <p className="m-0 text-xs text-description-muted">
          config.yaml does not change.
        </p>
      ) : (
        <pre
          tabIndex={0}
          aria-label="Changes to config.yaml"
          className="m-0 max-h-[50vh] overflow-auto rounded-default bg-editor p-2 text-2xs"
          data-testid="model-config-diff"
        >
          {diff.map((l, i) => (
            <div
              key={i}
              className={
                l.kind === "add"
                  ? "text-success"
                  : l.kind === "del"
                    ? "text-error"
                    : "text-description-muted"
              }
            >
              <span aria-hidden="true">
                {l.kind === "add"
                  ? "+ "
                  : l.kind === "del"
                    ? "- "
                    : l.kind === "gap"
                      ? "  ..."
                      : "  "}
              </span>
              {l.kind === "add" && <span className="sr-only">added: </span>}
              {l.kind === "del" && <span className="sr-only">removed: </span>}
              {l.text}
            </div>
          ))}
        </pre>
      )}
      <p className="m-0 text-2xs text-description-muted">
        Comments and every setting not shown here are kept.
      </p>
    </div>
  );
}
