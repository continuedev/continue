# Redesign: provider and model setup, configuration and cost

Status: research and proposal, 2026-12-25. Nothing here is built. Read against `origin/rc/2.76.0-candidate` at `bcbbd56349`. Follows `model-config-ux.md` (Track A), `provider-model-config.md` (accounts, catalog, routes), `cost-counter.md`, `import-from-other-tools.md` and the I/O monitor note (`plans/io-monitor.md` on `origin/plans/multi-session`).

The complaint this answers: it is far too difficult to add or edit a provider.

## 0. Summary

The earlier plans were built. The fork has provider accounts (`providers.yaml`), a model catalog (`models.yaml`), a five-step setup wizard, secure key storage, live model lists, a Bedrock connection test and a price table. Adding a provider is still hard, for four reasons that the code shows:

1. **The wizard writes things the rest of the GUI cannot edit.** A new connection becomes an account plus catalog models plus `from:` entries. The Configure dialog then lets a catalog model change its context length and nothing else, and the account form has no region or profile field, so a Bedrock account cannot be finished or repaired there. The way back is the YAML file.
2. **Failures are turned into empty lists.** A DNS failure, a TLS failure and a 500 all become "No models were returned. Check the API key." The local-server probe says "None found" to anyone whose models are in the cloud. A misspelled `provider:` makes the model vanish with no message. One schema error drops the whole config.
3. **The terminal agent has no setup at all.** `cn` can switch between configured models and nothing else. Every add, edit and key change is a hand edit, the first run demands an Anthropic key even when a working config exists, and a broken config leaves the TUI at "Model: Loading..." for ever.
4. **Model facts live in about fifteen tables that can disagree**, and unknown is not treated the same way twice: the editor says "no price known", the console leaves the request out of the total, and `cn` invents $1 and $2 per million tokens.

The proposal, in one paragraph: keep the three files, and make **connection, then credential, then models** the only shape there is. One Connections page where every row is editable in place. One `connection/test` and one `connection/listModels` for every provider, which return the provider's real error and a sentence saying what to change. One generated facts-and-prices file with a source and a date on every value and an explicit "unspecified". One secret lookup order for the editor and `cn`. The same core functions behind the GUI and behind `cn provider` and `cn model`. Twelve slices, the first three of which change no data model and only stop the product from saying things that are not true.

## 1. How this was researched, and what is not verified

- Four research passes: three over the code (editor GUI; core, config and prices; `cn`) and one over other tools' public documentation. Every claim below with a `file:line` comes from reading that file in the worktree. Nothing was run: no build, no test, no model request.
- I re-read these lines myself after the passes reported them: `StartScreen.tsx:116`, `localServers.ts:696-720`, `core.ts:800-820`, `core/config/yaml/models.ts:248-250`, `calculateRequestCost.ts:241-246`, `core/llm/index.ts:575-589`, `ModelConfigDialog.tsx:659-660`, `streamChatResponse.helpers.ts:1281-1301`, `onboarding.ts:34-64` and `:106-108`, `services/index.ts:109-124`, `CLIPlatformClient.ts:55-69`, `ServiceContainer.ts:252-258`, `extensions/cli/src/config.ts:145-147`, `modelFacts.ts:26-43`. The other line numbers were reported by the passes and not re-read; treat a line number as a pointer, and re-check it before building on it.
- Click counts are counted from the components, not measured in a running editor.
- Section 3 marks what could not be fetched as unverified.
- Not checked: JetBrains-specific rendering of any of these screens, beyond the two places the code hides a control for it.

## 2. As built: what a person does today

Paths are relative to the repository root. `PSF` is `gui/src/components/ProviderSetup/ProviderSetupFlow.tsx`; `MS` is `gui/src/components/modelSelection/ModelSelect.tsx`; `MCD` is `gui/src/components/ModelConfig/ModelConfigDialog.tsx`; `PC` and `PIC` are `ProvidersCard.tsx` and `ProviderInstancesCard.tsx` in `gui/src/pages/config/components/`; `MSec` is `gui/src/pages/config/sections/ModelsSection.tsx`; `prov` is `gui/src/pages/AddNewModel/configs/providers.ts`.

### 2.1 The files

| File                                                                                   | What it holds                                                                                                                                                        | Written by                                             |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `~/.continuous/config.yaml` (or `CONTINUOUS_GLOBAL_DIR`; `core/util/paths.ts:181-194`) | Models (inline, `connection:` or `from:`), roles, `modeModels`                                                                                                       | The wizard, the role and mode pickers, `cn` onboarding |
| `~/.continuous/providers.yaml`                                                         | Accounts: name, provider, address, key reference, `env` (`core/config/providers/providersFile.ts:22-129`)                                                            | The wizard, the account form                           |
| `~/.continuous/models.yaml`                                                            | Catalog: model facts, variants, routes (`core/config/providers/modelsFile.ts:22-147`)                                                                                | The wizard                                             |
| `~/.continuous/.env`                                                                   | Secrets, mode 0600 off Windows (`core/util/secretsFile.ts:9-42`)                                                                                                     | The wizard, `cn mcp add`                               |
| Editor secure storage                                                                  | Secrets: encrypted files in VS Code's global storage with the key in SecretStorage (`extensions/vscode/src/stubs/SecretStorage.ts:9-58`); Password Safe in JetBrains | The wizard                                             |
| `~/.continuous/index/globalContext.json`                                               | The model picked per profile and role in the editor; `cliSelectedModel` for `cn`                                                                                     | The pickers                                            |

So one new Bedrock connection touches up to five stores (`core/config/providers/accountSetup.ts:473-521`, `core/core.ts:2234`). That is defensible as storage. It is the reason an edit is hard: no single screen owns all five.

### 2.2 In the editor

All entry points open one wizard with five steps: start, credentials, models, use for, review (`MS:615`, `MS:400-434`, `MSec:95`, `PC:180`, `NoModelNotice.tsx:17`, and the command at `extensions/vscode/src/commands.ts:515`).

| Task                                     | Steps as built                                                                                                                                                                                                                                                                                  | Count                                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Add a Bedrock model                  | Model button (`MS:487`); "Add a model..." (`MS:615`); "An API key" (`StartScreen.tsx:78`), which opens on Anthropic (`PSF:163`); open the provider list (`PSF:1070`); choose "Amazon Bedrock", which is not in the popular group (`PSF:128-137`), and paste the key; Next; Next; "Review"; Save | 9 clicks, 1 field. A profile adds a select and a field; access keys add a select and 2 or 3 fields                                                                    |
| (b) Add a local OpenAI-compatible server | Detected: Model button; "Add a model..."; "Found: ... at 127.0.0.1:..."; Next; Review; Save. Manual: "A server on this computer", address defaults to `http://127.0.0.1:8080/v1/` (`prov:1162`)                                                                                                 | 6 clicks, 0 fields detected; 7 clicks and 0 or 1 field by hand                                                                                                        |
| (c) Change an API key                    | Model button; "Edit connection..." (`MS:434`); paste; Next; Review; Save                                                                                                                                                                                                                        | 5 clicks, 1 field. Five other routes exist (`PC:280`, `StreamError.tsx:179-193`, `PIC:98-146`, `MissingSecretsPanel.tsx:80`, `MCD:1365-1497`), each with its own form |
| (d) Switch the chat model                | Model button; pick                                                                                                                                                                                                                                                                              | 2 clicks. Writes `globalContext.json`, not the config (`core/core.ts:2352`), and overrides a mode's own model only until reload (`MS:330`)                            |
| (d) Per mode                             | Settings, Models, "Models per mode" (`MSec:206-220`)                                                                                                                                                                                                                                            | About 5 clicks. Hidden in JetBrains                                                                                                                                   |
| (d) Apply, embed, rerank                 | The "Roles" fold (`MSec:222-297`)                                                                                                                                                                                                                                                               | 2 clicks once there                                                                                                                                                   |
| (d) Compaction, subagents                | Only in "Assign models", which is hidden when the catalog is empty (`AssignModelsCard.tsx:12-19`, `:80`)                                                                                                                                                                                        | Not reachable for a config of inline models                                                                                                                           |

Nine clicks for Bedrock is not the worst of it. The worst is what happens on the tenth: wanting to change something.

### 2.3 In `cn`

Paths under `extensions/cli/src/`.

| Task             | As built                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First run        | "First run" means `~/.continuous/.onboarding_complete` is absent (`onboarding.ts:106-108`); an existing, working `config.yaml` is not looked at. The only question is "Enter your Anthropic API key:" with no provider choice and no skip, and a key that does not start `sk-ant-` is fatal (`util/apiKeyValidation.ts:26-34`). The key is written into `config.yaml` in plain text, twice, once per model (`onboarding.ts:34-48`) |
| (a) Bedrock      | Hand-edit `config.yaml`: `name`, `provider: bedrock`, `model`, `env.region` and one credential. About 5 fields. `CONTINUE_USE_BEDROCK=1` prints "Using AWS Bedrock" and marks onboarding done but adds no model (`onboarding.ts:59-64`)                                                                                                                                                                                            |
| (b) Local server | Hand-edit: `name`, `provider`, `model`, `apiBase`. `provider: llama.cpp` defaults to port 8000 here (`packages/openai-adapters/src/index.ts:186-188`) while the editor's wizard defaults to 8080                                                                                                                                                                                                                                   |
| (c) Change a key | No command. Edit each inline copy, or one line in `.env`, or one in `providers.yaml`. An exported variable of the same name wins over `.env`                                                                                                                                                                                                                                                                                       |
| (d) Switch model | `/model` lists chat models by name and persists the pick as `cliSelectedModel` (`util/modelPersistence.ts:7-18`). No flag selects by name: `--model` takes a path to a YAML file and adds a model (`shared-options.ts:67-76`)                                                                                                                                                                                                      |
| Anything else    | `/config` offers only "Local config.yaml" (`ui/ConfigSelector.tsx:37-47`). `cn models list` is OpenRouter's public list, not the person's models (`commands/models.ts:209-234`). MCP servers have `add`, `list`, `test` and `remove` (`commands/registerMcpCommand.ts:8-13`); models have no equivalent                                                                                                                            |

`cn` does read `providers.yaml` and `models.yaml` through the shared loader (`localModelFiles.ts:69-149`), so `connection:`, `from:` and `Name#variant` resolve. It ignores `routes` and does not offer unused catalog models (`configLoader.ts:321-329` against `core/config/yaml/loadYaml.ts:213`).

### 2.4 Dead ends

A dead end is a place where the form stops and the person is sent to a file, to documentation, or nowhere.

| #   | Where                                                                   | What happens                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | `MCD:639-668`                                                           | A catalog model, which is what the wizard creates, can change only its context length: "Other settings stay in models.yaml."                                                                                                                |
| D2  | `PC:139-149`, `ProviderConnectionRow.tsx:163-174`                       | "Test connection" on such a model opens that same dialog, which has no test                                                                                                                                                                 |
| D3  | `PIC:32-39`, `:406-417`                                                 | The account form has no region or profile field, so a Bedrock account cannot be completed in it. Workspace accounts: open the file                                                                                                          |
| D4  | `providerSetupUtils.ts:343-359`, `PSF:480`                              | Editing a Bedrock connection cannot replace access keys or the cross-region setting unless a model is added in the same pass                                                                                                                |
| D5  | `PSF:459-470`, `providerSetupUtils.ts:204`                              | "Environment variable (nothing is stored)" with an empty key: Next stays disabled and nothing says why                                                                                                                                      |
| D6  | `PSF:1344`, `ModelChecklist.tsx:266-270`                                | The text says "or type a model id". There is only a search box                                                                                                                                                                              |
| D7  | `providerSetupUtils.ts:428-442`, `gui/src/forms/modelListUtils.ts:8-13` | Embedding and reranking models are filtered out of live lists and not offered in "Use for"                                                                                                                                                  |
| D8  | `ModelRoleSelector.tsx:89-97`                                           | "Set up X model" opens a documentation page, not the wizard                                                                                                                                                                                 |
| D9  | `PC:262`                                                                | "The setup form has no page for X. Open its entry in config.yaml to change it."                                                                                                                                                             |
| D10 | `PC:300-336`, `:201-219`                                                | `uses:` blocks and YAML errors: open the file                                                                                                                                                                                               |
| D11 | `PC:190-247`                                                            | On a config that is not a local file the Add buttons still show; the refusal comes at Save                                                                                                                                                  |
| D12 | `PSF:581-586`                                                           | "Manage models" with a stored cloud key shows the bundled list only; no live refresh                                                                                                                                                        |
| D13 | `MCD:1355`                                                              | "Not available for X yet." A test exists for Bedrock, Anthropic and providers with a known OpenAI-compatible base (`core/util/anthropicSurfaceTest.ts:40`)                                                                                  |
| D14 | `prov:53-76`, `prov:451-459`                                            | The Bedrock region is a fixed list of 22. There is no field for an inference-profile ARN; "Custom model ID" is the only place for one, and it overrides every ticked model (`gui/src/forms/addModelFormUtils.ts:96`, `accountSetup.ts:232`) |
| D15 | `StreamError.tsx:268-311`                                               | A 429 or 404 offers only "View config"                                                                                                                                                                                                      |
| D16 | `cn`, all of 2.3                                                        | No add, edit, delete, set-key or default-by-name. `cn test-connection` and `cn facts` read raw `config.yaml` and reject `connection:` and `from:` models with "No model named X in config.yaml" (`commands/testConnectionConfig.ts:42-43`)  |
| D17 | `commands/doctorConfig.ts:207-231`                                      | `cn config check` does not check `providers.yaml` or `models.yaml`                                                                                                                                                                          |

### 2.5 Silent failures and messages that mislead

| #   | Where                                                                                                                 | What the person sees                                                                                         | Cause                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | `StartScreen.tsx:111-117`                                                                                             | "None found. Nothing answered on the usual ports of this computer."                                          | The probe looks only at 127.0.0.1 on a fixed set of ports, 1.5 s each (`core/llm/localServers.ts:696-720`). It never looks at configured models. Anything but a 401 or 403 counts as nothing there (`:680-688`). It is true and it reads as "you have no models" |
| F2  | `core/core.ts:815-818`, `PSF:643-648`                                                                                 | "No models were returned. Check the API key."                                                                | Every failure of `models/fetch` becomes `[]`; the real error is a toast that has already gone                                                                                                                                                                    |
| F3  | `core/llm/fetchModels.ts:162-165`, `:180-183`                                                                         | An empty list and nothing else                                                                               | Ollama and OpenRouter download errors are only logged. For Ollama, `models/fetch` scrapes the ollama.com library page and not the installed models (`:101-166`)                                                                                                  |
| F4  | `core/config/yaml/models.ts:248-250`                                                                                  | The model is not there                                                                                       | An unknown `provider:` returns no class and no error. A "did you mean" check exists, but only in the config-file checker (`core/config/yaml/configFileChecks.ts:212-247`)                                                                                        |
| F5  | `packages/config-yaml/src/load/unroll.ts:35-61`, `core/config/yaml/loadYaml.ts:226-233`                               | "Failed to parse config: ..." with a stack trace appended (`core/config/ProfileLifecycleManager.ts:104-125`) | One schema error in one model drops the whole config. `providers.yaml` and `models.yaml` fail per file and report only the first issue                                                                                                                           |
| F6  | `prov:1173`, `modelListUtils.ts:247`                                                                                  | Preset models ticked after a local listing failed                                                            | A bundled fallback. Models the server does not have can be saved                                                                                                                                                                                                 |
| F7  | `ReviewStep.tsx:46-56`, `accountSetup.ts:93-144`                                                                      | "X becomes Y. The N existing models on it keep their names and settings."                                    | For an account, a second account `name-2` is created and the existing models stay on the old address                                                                                                                                                             |
| F8  | `providerSetupUtils.ts:332`, `PSF:317`, `:530`                                                                        | "More > API base" passes its test and is then not saved                                                      | Ignored when the provider has a default base                                                                                                                                                                                                                     |
| F9  | `PSF:1183-1200`, `MCD:1321`                                                                                           | The test disagrees with the real connection                                                                  | The wizard tests the first preset and never sends a stored key; Configure's Bedrock test leaves out the key and access keys                                                                                                                                      |
| F10 | `core/core.ts:2160-2230`                                                                                              | "Could not save", and the key was stored                                                                     | The secret is written before the config                                                                                                                                                                                                                          |
| F11 | `gui/src/redux/thunks/updateSelectedModelByRole.ts:22-44`                                                             | Picking a model does nothing                                                                                 | No profile, or an unknown title: console only                                                                                                                                                                                                                    |
| F12 | `AssignModelsCard.tsx:102`                                                                                            | "Roles can only be saved to a local YAML config..."                                                          | Shown for any failure at all                                                                                                                                                                                                                                     |
| F13 | `cn`: `services/ServiceContainer.ts:252-258`, `ui/IntroMessage.tsx:125-128`, `ui/hooks/useChat.stream.helpers.ts:342` | "Model: Loading..." and a prompt that swallows messages                                                      | A config that fails to load is caught and logged at debug level; the default level is info, so it is not in the log either                                                                                                                                       |
| F14 | `cn`: `services/index.ts:109-124`, `util/yamlConfigUpdater.ts:52-65`, `:121-135`                                      | A config that changed by itself                                                                              | Headless with `ANTHROPIC_API_KEY` set and no `--config` rewrites `config.yaml` on every run with the key in plain text, and replaces the file when it cannot be parsed                                                                                           |
| F15 | `cn`: `config.ts:145-147`                                                                                             | "Failed to initialize LLM. Please check your configuration."                                                 | Names neither the model nor the provider                                                                                                                                                                                                                         |
| F16 | `cn`: `CLIPlatformClient.ts:116-123`, `init.ts:44-48`                                                                 | Nothing, then an authentication error                                                                        | The good "Secret not found locally" text goes to `console.warn`, which headless mode turns off; the literal `${{ secrets.X }}` is then sent as the key                                                                                                           |
| F17 | `cn`: `stream/streamChatResponse.helpers.ts:1281-1301`                                                                | A dollar figure                                                                                              | A model with no price row is costed at $1 in and $2 out per million tokens. The status bar shows it with no estimate mark (`ui/components/BottomStatusBar.tsx:94-102`)                                                                                           |
| F18 | `gui/src/hooks/useTotalUsage.ts:81-94`                                                                                | A total that is too low                                                                                      | Unpriced requests are left out and not counted                                                                                                                                                                                                                   |
| F19 | `core/util/modelPrice.ts:28` and its callers                                                                          | A price the person typed, ignored                                                                            | `pricing:` feeds the model dialog and the `cn` run budget, not the `cn` session cost or the console total                                                                                                                                                        |
| F20 | `LocalPlatformClient.ts:138-175` against `CLIPlatformClient.ts:55-69`                                                 | A key that works in the editor and not in `cn`, or the other way                                             | The editor reads secure storage, then `.env`, then the process environment last. `cn` reads the process environment first and has no secure storage                                                                                                              |

### 2.6 Capabilities, prices and metrics as built

- **Limits.** The order is config, then what a server or API reported, then `packages/llm-info`, then unknown (`core/llm/providerModelLimits.ts:57-121`). The getter still returns 128,000 when nothing is known (`core/llm/index.ts:575-589`); `cn` uses 200,000 for the same case (`extensions/cli/src/util/tokenizer.ts:18-38`). So an unknown window is two different guesses.
- **Tools.** Config wins. A provider that is not in the table is treated as no tools (`core/llm/toolSupport.ts:552-569`). A `capabilities:` list without `tool_use` turns tools off (`core/config/yaml/models.ts:111-135`). `cn` has no gate and uses a name pattern (`extensions/cli/src/utils/modelCapability.ts:13-24`).
- **Native or text tool calls.** Text when `experimental.onlyUseSystemMessageTools` is set or native support is false (`gui/src/redux/util/buildChatRequest.ts:234-240`); `toolDialect` in `cn` comes from config only (`stream/requestBody.ts:295-300`).
- **Tables that hold model facts.** At least these: `packages/llm-info/src/providers/*`, `bedrockModelCards.generated`, `openWeightModelCards.generated`, `promptCache.ts`, `core/llm/toolSupport.ts`, `core/llm/autodetect.ts`, `core/util/toolDialectPresetTable.ts`, `modelRetirements.generated.json`, `surfaceFacts.generated.json`, `core/llm/utils/calculateRequestCost.ts`, `cacheMinimums.ts`, `bedrockFamilyRules.ts`, `gui/src/pages/AddNewModel/configs/models.ts` and `providers.ts`, plus three downloaded lists (OpenRouter, the AWS price list, models.dev through `core/llm/communityCatalog.ts`). A curated context length beats the live one (`modelListUtils.ts:170-183`).
- **Prices.** `calculateRequestCost.ts` holds about 123 rows: Anthropic, Nova, Bedrock and OpenAI. Bedrock is matched on the id that was sent (`:762-831`). `BEDROCK_REGIONAL_FACTOR = 1.1` (`:241`) applies to ids with a `us`, `eu`, `apac`, `jp`, `au` or `ca` prefix and to bare in-region ids of the listed vendors; `global.` is 1. The repository's own test lists the Bedrock ids with no row (`core/llm/utils/bedrockCataloguePrices.vitest.ts:70-103`): among them `deepseek.v3-v1:0`, `llama3-1-405b`, four Mistral ids, `pixtral-large`, Cohere `command-r` and `r-plus`, `jamba-1-5`, `palmyra-x4` and `x5`, `kimi-k3.1`, `glm-5.3` and `5.4`, and six OpenAI ids. Google, Mistral, xAI and DeepSeek direct are priced only through models.dev on an exact id match. Two likely undercounts: the long-context tier is ignored for OpenAI models on Bedrock (`:840-854`), and a row without cache rates prices cache tokens at $0 (`:576-578`).
- **The editor's words for unknown** are "not published", "no price known", "not billed per token" and "not reported" (`gui/src/components/ProviderSetup/modelFacts.ts:26-43`). The house word is "unspecified". A server that says tools are not supported also shows "not reported" (`fetchProviderModels.ts:35-40`), which is a wrong answer and not an unknown one.
- **Metrics.** `Usage` carries tokens, cache counts, timings and the sent model id (`core/index.d.ts:1482-1546`). I/O monitor phase 1 exists: per provider and model, requests, failures, retries, tokens, output rate and first-token time (`core/llm/ioRecord.ts:72-100`), shown in Settings (`ModelUsageRecord.tsx:60-82`). It is in memory only, has no cost column, and `cn` does not use it.

## 3. What other tools do

Fetched 2026-12-25 unless marked. "Not stated" means the page did not say, not that the tool lacks it.

| Tool          | Adding a credential                                                                                                                                                                                                                                                    | Where the secret lives                                         | Model list                                                                                                                                                                                                                                              | Facts and prices                                                                                                                                            | Source                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code   | `/login`; environment variables; a Bedrock wizard (`/setup-bedrock`) that offers a detected AWS profile, a Bedrock API key, access keys or the environment, asks for the region, and checks which models the account can invoke. `/status` shows the credential in use | macOS Keychain; elsewhere a 0600 file                          | Pinned ids, not a general list                                                                                                                                                                                                                          | `/usage` prices locally at list price; a managed `modelPricing` setting overrides                                                                           | https://code.claude.com/docs/en/authentication, https://code.claude.com/docs/en/amazon-bedrock.md, https://code.claude.com/docs/en/costs.md                 |
| Codex CLI     | `codex login`, `--with-api-key` from stdin, `login status`. Providers are `[model_providers.<id>]` tables with `base_url`, `env_key`, `wire_api`                                                                                                                       | A file or the OS store, chosen by `cli_auth_credentials_store` | Not stated                                                                                                                                                                                                                                              | `model_context_window` override; a catalog file path                                                                                                        | https://developers.openai.com/codex/auth, https://developers.openai.com/codex/config-advanced                                                               |
| Cursor        | Settings, Models, paste, Save. Bedrock by role has a "Test model ID" with "Validate & Save"                                                                                                                                                                            | Not stored server-side but sent with each request              | Not stated                                                                                                                                                                                                                                              | Not stated                                                                                                                                                  | https://cursor.com/docs/settings/api-keys, https://cursor.com/docs/settings/aws-bedrock                                                                     |
| Zed           | A settings form, or environment variables, which win over the keychain                                                                                                                                                                                                 | System keychain                                                | Ollama and llama.cpp are found automatically. Bedrock calls `ListInferenceProfiles` and `ListFoundationModels`, and falls back to models.dev without the permission. OpenAI-compatible models are declared by hand with `max_tokens` and `capabilities` | Not stated                                                                                                                                                  | https://zed.dev/docs/ai/use-api-access, https://zed.dev/docs/ai/use-a-local-model, https://zed.dev/docs/ai/use-a-gateway                                    |
| Cline         | One page per Bedrock method: API key, IAM credentials, CLI profile. Region plus a cross-region checkbox                                                                                                                                                                | VS Code SecretStorage (unverified, from memory)                | Dynamic listing "may need" `bedrock:ListFoundationModels`                                                                                                                                                                                               | OpenAI-compatible form has Context Window, Max Output Tokens, Image Support, Input Price and Output Price fields                                            | https://docs.cline.bot/provider-config/aws-bedrock/api-key, https://docs.cline.bot/provider-config/openai-compatible                                        |
| Roo Code      | Credentials or a profile, region, cross-region checkbox, VPC endpoint                                                                                                                                                                                                  | SecretStorage (unverified, from memory)                        | OpenRouter's list is fetched                                                                                                                                                                                                                            | The same six model fields as Cline                                                                                                                          | https://docs.roocode.com/providers/bedrock, https://docs.roocode.com/providers/openai-compatible, https://docs.roocode.com/providers/openrouter             |
| Aider         | Flags, environment, `.env`, a YAML file                                                                                                                                                                                                                                | No keychain mentioned                                          | `--list-models`                                                                                                                                                                                                                                         | LiteLLM's file, with `.aider.model.metadata.json` overriding by the same field names. An unknown model gets a warning that its window and costs are unknown | https://aider.chat/docs/config/api-keys.html, https://aider.chat/docs/config/adv-model-settings.html, https://aider.chat/docs/troubleshooting/warnings.html |
| OpenCode      | `/connect`, choose a provider, enter the credential, then `/models`                                                                                                                                                                                                    | `auth.json` (unverified, from memory)                          | models.dev is the catalog; live discovery for Ollama, LM Studio, vLLM and gateways; a discovered model takes missing facts from the same id on models.dev                                                                                               | `limit`, `cost` and `capabilities` per model in config                                                                                                      | https://opencode.ai/docs/providers/, https://opencode.ai/docs/models/                                                                                       |
| LiteLLM proxy | A config file, or the admin UI. "Test Connection" re-checks against the provider with the stored credential                                                                                                                                                            | `os.environ/NAME` references; the database keeps the reference | n/a                                                                                                                                                                                                                                                     | The cost map, overridable per model. Precedence: request price, provider-returned cost, deployment price, map                                               | https://docs.litellm.ai/docs/proxy/model_management, https://docs.litellm.ai/docs/proxy/custom_pricing                                                      |
| OpenRouter    | A bearer key, or OAuth with PKCE. `GET /api/v1/key` checks a key and returns the remaining limit                                                                                                                                                                       | n/a                                                            | `GET /api/v1/models`, with `?supported_parameters=tools`                                                                                                                                                                                                | Prices as strings in USD per token, `context_length`, `supported_parameters`                                                                                | https://openrouter.ai/docs/api-reference/authentication, https://openrouter.ai/docs/api-reference/limits, https://openrouter.ai/docs/guides/overview/models |

The three machine-readable sources:

| Source                                         | Shape                                                                                                                                                                                                                                   | Bedrock ids                                                  | Licence                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| models.dev `api.json`                          | Provider, then model. `limit.{context,input,output}`, `cost.{input,output,cache_read,cache_write,...}` in USD per million, `tool_call`, `attachment`, `reasoning`, `modalities`, `status`. Each provider lists its `env` variable names | Keyed by the full id with its prefix, each priced on its own | MIT (https://raw.githubusercontent.com/anomalyco/models.dev/dev/LICENSE)                           |
| LiteLLM `model_prices_and_context_window.json` | Flat, model id to entry. `input_cost_per_token`, `max_input_tokens`, `supports_function_calling`, `supports_vision`, `supports_prompt_caching`, `deprecation_date`                                                                      | Three styles: bare, profile-prefixed, and region-pathed      | MIT outside the enterprise folder (https://raw.githubusercontent.com/BerriAI/litellm/main/LICENSE) |
| OpenRouter `/api/v1/models`                    | `{data: [...]}`. `pricing`, `context_length`, `architecture.input_modalities`, `supported_parameters`                                                                                                                                   | n/a                                                          | An API response, a reseller's price                                                                |

On the 10% premium: Anthropic's pricing page says regional and multi-region endpoints carry "a 10 percent premium over global endpoints" for Claude 4.5 and later on Bedrock and Google Cloud (https://platform.claude.com/docs/en/about-claude/pricing). The two community sources disagree about a bare Bedrock id for Sonnet 4.5: LiteLLM prices it like `global.`, models.dev prices it like `us.`. This fork prices a bare in-region id at the premium, which matches models.dev. Whichever is right, a merge of sources has to pick one on purpose.

What to take from this:

1. **Ask for the credential, then check what the account can actually use** (Claude Code's Bedrock wizard, Zed's `ListInferenceProfiles`, OpenRouter's `/key`). Nobody good makes the person choose a model before the key has been proven.
2. **A custom endpoint needs four facts and two prices in the form itself** (Cline, Roo, Zed), not in a second dialog.
3. **One catalog, filled from the live list, with user values on top** (OpenCode over models.dev, Aider over LiteLLM).
4. **Say which credential is in use** (`/status`, `login status`). This fork can say it in Connections for Bedrock and nowhere in `cn`.
5. **Unknown cost is a warning, not a number** (Aider). The OpenHands and LiteLLM failure, unknown counted as zero, is recorded in `cost-counter.md`; `cn`'s $1 and $2 is the same mistake with a different number.

## 4. The redesign

### 4.1 Principles

1. **Whatever a form writes, a form can edit.** No screen ends at "open the file". The file stays readable and hand-editable, and an "Open file" link stays, as a choice.
2. **A failure is shown as the provider reported it, with one sentence that says what to change.** A list call never returns an empty list in place of an error.
3. **A fact is a value with a source, or it is "unspecified".** Never 0, never blank, never a guess that looks like a measurement. A guess the product must make to work (a context window to plan against) is shown as "assumed 128,000" and is one number in one place.
4. **The editor and `cn` call the same functions and read the same files in the same order.** A difference between them is a bug unless this document lists it.
5. **Fewer concepts on screen than in the files.** The person sees connections and models. Accounts, catalog entries, `from:` references and secret references are how they are saved.

### 4.2 The data model: connection, credential, models

The three files stay. What changes is that the wizard, the forms and `cn` all speak one shape, and the inline form becomes something that is read and converted, not written.

```
Connection                      providers.yaml
  name          bedrock-us
  provider      bedrock                  the wire protocol and its adapter
  endpoint      region us-east-1         or apiBase for HTTP providers
  credential -> Credential
  options       proxy, timeout, headers, service tier

Credential                      a reference, never the value
  kind          apiKey | awsProfile | awsKeys | awsDefault | none
  where         secure | file | env      and the name to look up
  state         set | missing | rejected (from the last test, with its date)

Model                           models.yaml
  name          Claude Sonnet 4.5
  connection -> Connection               or routes: up to three
  id            us.anthropic.claude-sonnet-4-5-...   the id that is sent
  facts         context, max output, tools, images, tool-call style
                each one: value | unspecified, and where it came from
  price         input, output, cache read, cache write
                each one: value | unspecified, and where it came from
  variants      plan, act, ...

Assignment                      config.yaml
  roles         chat, edit, apply, autocomplete, embed, rerank, summarize, subagent
  modeModels    plan, agent, chat
```

Changes to the schema, all additive:

- `providers.yaml`: an optional `credential:` block beside today's `apiKey` and `env` keys. Today the kind is implied by which of `apiKey`, `env.profile` and `env.accessKeyId` happen to be set, and the adapter and core resolve a half-set pair differently (`packages/openai-adapters/src/apis/Bedrock.ts:261-273` throws; `core/llm/llms/Bedrock.ts:1947-1973` falls through). An explicit kind removes the guess. Old files keep working; the loader derives the kind.
- `models.yaml`: nothing new for facts and prices (`capabilities`, `contextLength` and `pricing` exist). What is new is that a missing value means "unspecified" everywhere, and that the catalog entry is editable in full (D1).
- `config.yaml`: nothing. Inline models (`provider`, `apiBase`, `apiKey` on the model) still load. Opening one in the form offers "Move to a connection", which exists today as `convertConnectionToAccount` (`core/core.ts:1109`). The wizard already writes accounts; after this, nothing writes inline, including `cn` onboarding.

Not proposed: merging the three files into one, or a database. Three files with one editor is cheaper than one new file with a migration, and `provider-model-config.md` gives the reason they are separate (key references apart from models that can be shared in a repository).

### 4.3 One page: Connections

Settings, Models becomes two blocks: Connections (what you have) and In use (what does which job). The wizard remains as the first-run path and is the same component as "Add connection".

```
 Connections                                              [ + Add connection ]
 ------------------------------------------------------------------------------
 (ok) bedrock-us      Amazon Bedrock   us-east-1    API key, secure storage
      4 models        tested 2 min ago, 412 ms              [ Test ] [ Edit ] [...]
        Claude Sonnet 4.5   us.anthropic.claude-sonnet-4-5..  1M ctx  tools  $3.30 / $16.50
        Nova Lite           us.amazon.nova-lite-v1:0          300K    tools  $0.06 / $0.24
        Qwen3 Coder 30B     qwen.qwen3-coder-30b-a3b-v1:0     256K    tools  price unspecified
        + 1 more                                            [ Add or remove models ]

 (!!) strata          OpenAI-compatible  127.0.0.1:8080    no key needed
      1 model         not answering: connection refused     [ Test ] [ Edit ] [...]
        The server at http://127.0.0.1:8080/v1/ refused the connection.
        Start it, or change the address with Edit.

 (??) anthropic-work  Anthropic                            key ANTHROPIC_API_KEY (environment)
      2 models        key is not set on this machine        [ Enter key ] [ Edit ] [...]

 Found, not added
      OPENAI_API_KEY is set in your environment             [ Add OpenAI ]
      A server answers at 127.0.0.1:1234 (LM Studio)        [ Add ]
 ------------------------------------------------------------------------------
 In use
   Chat          Claude Sonnet 4.5  v      Plan    Claude Sonnet 4.5  v   effort medium v
   Autocomplete  Qwen3 Coder 30B    v      Agent   Qwen3 Coder 30B    v
   Edit          same as Chat       v      Apply   unspecified (uses Chat)  v
   Embed         unspecified        v      Rerank  unspecified  v   Summarize  same as Chat v
```

What this fixes by construction:

- F1: local detection becomes a line under "Found, not added". When nothing answers, that line is absent, and nothing says "None found" next to a list of configured models. The start screen of the wizard, when it does report, says "No server answered on this computer (ports 8080, 8000, 1234, 11434, ...). Enter an address if yours is elsewhere."
- D2, D13: Test is on the connection and works for every provider (4.5).
- D8, D7: each role select has "Add a model for this..." as its last entry, which opens Add with that role's filter, including embedding and reranking models.
- The role block shows the real default: "same as Chat" or "unspecified", per the settings rule, where today an empty select hides what is used.
- (c) Change a key: Edit, paste, Save. 3 clicks from the page, 4 from the chat ("Edit connection..." stays in the picker).

Edit opens one form for the connection, the same for every provider, with provider-specific fields declared in one table (today `prov` for the wizard and a second, shorter list in `PIC:32-39`):

```
 Edit connection: bedrock-us                                              [x]
 ---------------------------------------------------------------------------
 Name         [ bedrock-us            ]
 Provider     Amazon Bedrock            (change: add a new connection)
 Region       [ us-east-1           v ]  type any region; default us-east-1
 Sign in with ( ) Bedrock API key        saved in secure storage  [ Replace ]
              ( ) AWS profile            [ default v ]  found: default, work-sso
              ( ) Access keys
              ( ) Whatever AWS finds     environment, SSO, instance role
 Model ids    (o) Use the ids AWS lists for this account
              ( ) Add a prefix: [ us v ]   global costs 10% less where offered
 More         proxy: unspecified   timeout: 120 s (default)   service tier: default

 Test         (ok) Signed in as API key ...a91f  (ok) 37 models listed
              (ok) Sent 8 tokens to nova-lite, 390 ms
                                                   [ Test again ]  [ Save ]
 ---------------------------------------------------------------------------
 Used by 4 models. Saving changes the address for all of them.
```

- D3, D4, D14: every Bedrock field is on the one form, region is free text with suggestions, and an inference-profile ARN is a model id like any other (4.6), not a hidden override.
- F7: the form says how many models the change applies to and then does that. It never creates `name-2` behind a sentence that says otherwise.
- F8: a field that will not be saved is not shown.
- Profile names come from the names in `~/.aws/config` only. The credentials file is never read by this product; the AWS SDK reads it when a request is made.

### 4.4 Adding a connection: one screen, checked as you type

The five steps become one screen that grows. Target: Bedrock in 4 clicks and one paste; a detected local server in 3 clicks.

```
 Add a connection                                                         [x]
 ---------------------------------------------------------------------------
 1  Where     [ Anthropic ] [ OpenAI ] [ Amazon Bedrock ] [ Google ] [ OpenRouter ]
              [ A server on this computer or network ]   [ More providers v ]
              Found: OPENAI_API_KEY in your environment      [ Use it ]
              Found: a server at 127.0.0.1:8080 (llama.cpp)  [ Use it ]
              Import from Claude Code, Codex, OpenCode, Cline ...   [ Look ]

 2  Sign in   Region [ us-east-1 v ]
              (o) Bedrock API key  [ ****************************a91f ]
              Keep the key in: secure storage (default)  v
              (ok) Key accepted. 37 models this account can call.

 3  Models    [x] Claude Sonnet 4.5   us.anthropic...   1M     tools  $3.30 / $16.50
              [x] Claude Haiku 4.5    us.anthropic...   200K   tools  $1.10 / $5.50
              [ ] Nova Lite           us.amazon...      300K   tools  $0.06 / $0.24
              [ ] OpenAI GPT-OSS 120B openai.gpt-oss..  128K   tools  price unspecified
              search or type an id: [ arn:aws:bedrock:...            ] [ Add ]
              31 more   |   6 listed but not enabled for this account  [ Why? ]

 Use for      Chat, Edit, Apply (change)         prices are list price, per million
                                                              [ Cancel ]  [ Save ]
```

- Bedrock moves into the first row. The owner uses it; it is the one provider with four ways to sign in, and it is where people get stuck.
- Section 2 runs the test when the key field loses focus or a paste ends, and section 3 fills from that same call. There is no Next. If the test fails, section 3 does not appear and the reason is where the tick would be.
- D6: "type an id" is a field. It accepts any id, including an ARN. A typed id that the live list does not contain is saved, with every fact "unspecified" and one line: "Not in the list this account returned. It is saved as typed."
- F6: a failed listing shows the failure and the typed-id field. Bundled presets are offered only labelled "from the bundled list, not checked against this server", and none is ticked.
- D5: the environment-variable choice asks for the variable's name, checks whether it is set now, and says so. Save is enabled either way, because a variable set by a launcher is a legitimate setup; the row then shows "not set in this process".
- "Use for" is one line with the defaults stated, not a step. Review is dropped: the screen is the review. A second confirmation appears only when something will be removed.
- F10: Save writes the files first and the secret last, and on a failed file write removes the secret it just stored.

For a custom server the facts and prices are in section 3 itself, as Cline, Roo and Zed do:

```
 3  Models    [x] qwen3.8-flash   context [ 524288 ] reported by the server
                                  tools   [ yes v  ] reported    images [ unspecified v ]
                                  tool calls [ native v ]        [ Check with a real call ]
                                  price   [ unspecified ] in  [ unspecified ] out   per million
                                          a server you run: not billed per token  [ set 0 ]
```

An empty price stays "unspecified". "set 0" is a deliberate act, as `cost-counter.md` requires.

### 4.5 One test, one list, real errors

Two core messages replace `bedrock/testModel`, `bedrock/listModels`, `openaiCompat/testConnection`, the Anthropic surface test, `models/fetch` and `llm/listModels` as the GUI and `cn` see them. The existing functions stay behind them.

```
connection/test { connection | draft, model? }  ->
  { steps: [ { step: "resolve" | "reach" | "signIn" | "list" | "invoke" | "tools",
               ok, ms,
               detail,     // what happened, in the provider's words when it gave any
               status?,    // HTTP status or SDK error name
               fix? } ],   // one sentence: what to change, and where
    credentialUsed }       // "API key ...a91f from secure storage", never the key

connection/listModels { connection | draft }  ->
  { models: [ { id, name?, facts, price, usable: "yes" | "no" | "unspecified", why? } ],
    source: "live" | "bundled",
    error?: { detail, status?, fix } }    // present whenever source is not "live"
```

Rules:

- A draft carries the typed key or a reference to the stored one. F9 goes away because the test uses the credential that will be used.
- `fix` comes from a table keyed by provider and failure. The Bedrock half exists (`core/llm/llms/bedrockHelpers.ts:82-198`). Every other provider starts with five rows: cannot resolve the host, connection refused, TLS, 401 or 403, and 404 on the list path. A `fix` never says to try again. Where a retry is the remedy (an expired SSO session) it names the command and then what to press.
- No row matches: `detail` is shown in full with a Copy button and "This error is not one the product recognises. The connection was not saved." That is honest, and it tells the person nothing was half-done.
- Ollama lists installed models from `/api/tags` (`core/llm/llms/Ollama.ts:891-915`). The library scrape (F3) becomes a separate "models you could pull" section or is removed (owner decision 7).
- Bedrock `usable` comes from the access check that exists (`core/llm/llms/Bedrock.ts:537-574`), and the "6 listed but not enabled" line in the mockup is its `why`.
- `invoke` sends a few tokens and costs money. It runs on the Test button and never as a side effect of opening a form. The wizard's automatic check stops at `list`.
- The I/O monitor is the history: each test is a record, and a connection row's "tested 2 min ago, 412 ms" and "3 of the last 20 requests failed" come from it (4.9).

Messages to replace, with the text proposed:

| Today                                                               | Proposed                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "None found. Nothing answered on the usual ports of this computer." | On the start screen only when the person chose the local path: "No server answered on this computer (ports 8080, 8000, 1234, 11434 and others). Enter the address if yours uses another port or another machine." |
| "No models were returned. Check the API key."                       | The step that failed, for example: "api.example.com could not be resolved (ENOTFOUND). Check the address: `https://api.example.com/v1/`."                                                                         |
| (nothing, model missing)                                            | "Model "X" has provider "bedrok", which is not a provider. Did you mean "bedrock"? The model was skipped."                                                                                                        |
| "Failed to parse config: ..." plus a stack trace                    | "config.yaml line 14: `contextLength` must be a number, and is "200k". Model "X" was skipped; the other 5 loaded." with [ Fix in form ] and [ Open at line 14 ]                                                   |
| "Failed to initialize LLM. Please check your configuration."        | "Model "X" could not start: provider "foo" is not a provider. Run `cn provider list` to see the ones you have."                                                                                                   |
| "Model: Loading..." for ever                                        | The load error, in the transcript, with the file and line, and `/model` still usable if any other model loaded                                                                                                    |
| "Roles can only be saved to a local YAML config..." for any failure | That text only for that cause; otherwise the cause                                                                                                                                                                |
| "Could not save"                                                    | What was not saved, why, and whether anything was written                                                                                                                                                         |

### 4.6 Model ids, discovery and Bedrock

- The id that is stored is the id that is sent. For Bedrock that is the inference-profile id or ARN that `ListInferenceProfiles` returned, so the price row (keyed on the sent id, `calculateRequestCost.ts:762-831`) and the regional factor follow from the choice the person can see. The `crossRegionInference` setting remains for old configs; new connections store ids as listed.
- The form says what a prefix costs: next to a `us.` id and its `global.` twin, "global: 10% less" where the table has both. This is the one place the premium becomes a decision and not a surprise on an invoice.
- Region: free text with the known list as suggestions. `AWS_REGION` is read when the connection has no region, and the form shows "us-west-2, from AWS_REGION". Today core defaults to us-east-1 while the adapter passes undefined to the SDK (`packages/openai-adapters/src/apis/Bedrock.ts:366`, `:393`), so the editor and `cn` can send to different regions from the same file. One resolver, used by both.
- `auto` maps every `ap-` region to `apac` (`core/llm/llms/bedrockHelpers.ts:47-52`), while `jp.` and `au.` profiles exist. Taking ids from the listing removes the mapping from the new path.
- `modelArn` is accepted as an `env` key and, as far as the core pass could find, not used in `core/llm/llms/Bedrock.ts`. Either wire it or reject it at load with a message. Not verified beyond a search.

### 4.7 One source for facts and prices

Today's fifteen tables become one generated file plus one hand-kept override file, both in `packages/llm-info`, read by core, the GUI and `cn`.

```
facts.generated.json     built by scripts/refresh-model-facts.mjs, checked in
  key: provider + id (for Bedrock, the full id with its prefix)
  per fact: { value, source: "models.dev" | "litellm" | "aws-price-list" | "provider-page", asOf }
facts.overrides.json     hand-kept: only the rows where we know better, each with a URL and a date
```

- **Refresh is a script a person runs and reviews**, not a runtime download. `cost-counter.md` decided that for prices; the same reasoning holds for limits. The script reads models.dev, LiteLLM and the AWS price list, writes the merged file, and prints every disagreement between sources. A disagreement is resolved in the override file, with the provider's page as the reference, or left "unspecified".
- **Precedence at run time**, one function: what the person set; then what the server or account reported live; then overrides; then generated; then "unspecified". Each value carries which of those it is, and the Overview panel that already shows provenance (`gui/src/components/ModelConfig/ModelOverview.tsx:101-179`) reads it from there.
- **Unknown is a type, not a number.** `contextLength` is `number | undefined` to the edge. The one place a guess is needed (a window to plan a prompt against) calls `assumedContextLength()`, which returns 128,000 and marks the model "assumed", in the editor and in `cn` alike (today 128,000 and 200,000).
- **Tools: three states.** yes, no, unspecified. "The server says no" shows "no". A provider missing from the table is "unspecified", and the product then does what the person chose for unspecified (owner decision 5), not a silent false.
- **Prices move into the same file.** `calculateRequestCost.ts` keeps the arithmetic (cache multiples, long-context tiers, the regional factor) and loses its rows. The missing Bedrock rows listed in `bedrockCataloguePrices.vitest.ts:70-103` are filled by the refresh where a source has them, and stay "unspecified" where none does; that test becomes "every id the product offers is either priced or listed as unspecified on purpose".
- **A typed price is used everywhere** (F19): the session cost in `cn`, the console total and the per-request summary read `pricing:` first.
- **No invented price** (F17): `cn` shows "cost unspecified for 2 of 5 models" and a total "at least $0.41". The console total gains the same line (F18).
- **One vocabulary**: "unspecified" replaces "not published", "no price known" and "not reported". "Not billed per token" stays, because it is a fact and not an unknown.
- The existing runtime models.dev download (`core/llm/communityCatalog.ts:39-77`, started from `core/core.ts:846-873`) is the one thing that contradicts the decision in `cost-counter.md`. It either goes, or stays as an explicit "Look up this model online" button (owner decision 4).

The wizard's preset list (`gui/src/pages/AddNewModel/configs/models.ts`, about 118 entries) is then a list of ids to recommend, and no longer a second copy of their facts.

### 4.8 Secrets

One lookup order, in one module, used by the editor and by `cn`:

1. The process environment, when the connection says its key is an environment variable.
2. The shared secret store (see below).
3. `~/.continuous/.env`.
4. The workspace `.env` files, for a trusted workspace only.
5. The process environment, for a name not found above.

The decision that matters is step 2. Today the editor's secure storage cannot be read by `cn`, so a connection set up in the editor with the default storage fails in the terminal with a missing-secret error, and the fix is to store the key a second time.

| Option                                                                           | Editor           | `cn`                                             | Cost                                                                                                                                                         |
| -------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A. OS keychain from core (Windows Credential Manager, macOS Keychain, libsecret) | Reads and writes | Reads and writes the same entry                  | A native module in the extension and in the `cn` package, on every platform both ship for. No keychain on a headless Linux box, so the `.env` fallback stays |
| B. Keep the editor's store; `cn` uses `.env`                                     | As today         | `.env`, 0600 off Windows, unprotected on Windows | Nothing new. Two copies of a key, two places to rotate it                                                                                                    |
| C. `.env` is the default for everyone                                            | Plain text       | Plain text                                       | Simple and shared. Worse than today for editor-only users                                                                                                    |

Recommendation: A, as a late slice, with B made honest first. "Honest" means: the wizard's storage choice reads "secure storage: this editor only" and "`.env` file: this editor and `cn`"; `cn` on a missing secret says "X is stored in the editor's secure storage, which the terminal cannot read. Run `cn provider set-key bedrock-us` to store it for the terminal."; and that message is printed in headless mode too (F16).

Also in this area:

- Nothing writes a key inline. `cn` onboarding writes an account and a `.env` entry. F14's rewrite-on-every-run is removed outright: an environment key is used from the environment and nothing is written.
- A request is never sent with a literal `${{ secrets.X }}` as the key. The editor already refuses (`core/llm/index.ts:698-703`); `cn` must as well.
- The plain-text key migration covers `apiKey` only (`core/config/providers/providerInstances.ts:394-425`). Extend it to `env.secretAccessKey` and to `requestOptions.headers` values that look like credentials.
- `.env` and the config files get an ACL restricted to the current user on Windows, where `setConfigFilePermissions` does nothing today (`core/util/paths.ts:33-41`).

### 4.9 Cost and throughput

- The connection row and the model row show what the I/O monitor recorded: requests, failures, output rate, first-token time, and now cost, with "unspecified" where a model has no price.
- The record is written to disk per day (the I/O monitor note, section 5, already asks where the numbers are kept), so a restart does not empty it and `cn` can add to it and read it. `cn` gains `/usage`, which is the same table.
- Every dollar figure says what it is: "list price, standard tier". A Bedrock row says which id was priced and whether the regional factor applied: "us.anthropic... at regional rate (+10%)".
- A price row with no cache rates prices cache tokens as "unspecified", not $0, and the request's cost is then "at least".

### 4.10 The same thing in `cn`

`cn` gets the commands MCP servers already have, over the same core functions as the forms (`accountSetup`, `connection/test`, `connection/listModels`), and one TUI screen.

```
cn provider add [bedrock|anthropic|openai|local|...]   interactive; flags for scripts:
      --name bedrock-us --region us-east-1 --key-env AWS_BEARER_TOKEN_BEDROCK
      --api-base http://127.0.0.1:8080/v1/ --profile work-sso
cn provider list                      name, provider, endpoint, credential state, last test
cn provider test <name> [--invoke]    the steps of 4.5, one per line; exit 0 or 2
cn provider set-key <name>            reads the key from stdin or a hidden prompt, never argv
cn provider edit <name> [--region ...]   cn provider remove <name>
cn model list [--connection <name>] [--available]     yours; --available asks the provider
cn model add <connection> <id> [--context N] [--price-in X --price-out Y]
cn model use <name> [--role chat|edit|...]            the default, by name
cn model remove <name>
cn --model <name>                     select by name for this run (a path still works)
```

```
 /providers
 +-----------------------------------------------------------------------------+
 | Connections                                              a add   e edit     |
 | > (ok) bedrock-us     Bedrock  us-east-1   key: .env          4 models      |
 |   (!!) strata         OpenAI-compatible 127.0.0.1:8080  refused 14:02       |
 |   (??) anthropic-work Anthropic  key not readable here (editor storage)     |
 |                                                                             |
 |   t test   k set key   m models   d remove   enter: details   esc: back     |
 +-----------------------------------------------------------------------------+
```

First run changes from "enter your Anthropic key" to: if a config with a usable model exists, start. Otherwise show `cn provider add` with what was found in the environment at the top, and a way to skip. F13 and F15 are fixed by surfacing the load error in the transcript.

Parity table, after the slices:

|                                | Editor               | `cn`                                       |
| ------------------------------ | -------------------- | ------------------------------------------ |
| Add, edit, remove a connection | Form                 | `cn provider ...`, `/providers`            |
| Set or replace a key           | Form                 | `cn provider set-key`, `k`                 |
| Test                           | Button               | `cn provider test`, `t`                    |
| List what the account offers   | Section 3 of Add     | `cn model list --available`                |
| Add a model by typed id        | Field                | `cn model add`                             |
| Default model                  | Picker; In use block | `/model`; `cn model use`; `--model <name>` |
| Facts and prices shown         | Rows, Overview       | `cn model list`, `cn facts`                |
| Cost and rates                 | Settings, console    | `/usage`, `/info`                          |
| Import                         | Add screen           | `cn provider import`                       |

One difference stays on purpose: the model picked in the editor and the model picked in `cn` are separate (`globalContext.json` per profile, and `cliSelectedModel`). They are session habits, not configuration. What must agree is the configured default, `roles` and `modeModels`, which both read.

### 4.11 Import

`import-from-other-tools.md` has the adapter design. This note adds the order and the rule.

- **From the environment, first**, because it is exact and needs no parsing: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `AWS_BEARER_TOKEN_BEDROCK`, `AWS_PROFILE` with `AWS_REGION`, `OLLAMA_HOST`, and the `env` names models.dev lists per provider. An imported environment key is saved as a reference to the variable. The value is never copied to a file unless the person chooses a store.
- **From other tools**, read-only and shown before anything is written: Claude Code (`~/.claude/settings.json` `env`: Bedrock flag, region, pinned model ids), Codex (`~/.codex/config.toml` `model_providers`: `base_url`, `env_key`), OpenCode (`opencode.json` `providers`), Aider (`.aider.conf.yml`, `.aider.model.metadata.json` for limits and prices), Zed (`settings.json` `language_models`), Cline and Roo (endpoints and model ids from their settings; their keys are in the editor's secret storage for another extension and are not readable).
- The rule: import brings endpoints, model ids, limits and prices. It brings a key only as a reference to an environment variable. It never opens another tool's credential file (`~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.aws/credentials`). Each imported row says where it came from.

### 4.12 When a model is misconfigured

One table of states, shown the same way in the picker, the Connections page, a failed request and `cn`:

| State                                | Detected                   | Shown                                                                     | Action offered                                                                               |
| ------------------------------------ | -------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| File does not parse                  | At load                    | The file, line and column, and what YAML expected. Other files still load | Open at line; "Restore the last version that loaded" (the `.bak` exists, `paths.ts:505-601`) |
| One entry fails the schema           | At load, per entry (new)   | The entry, the field, the value and the allowed values. The rest load     | Fix in form; Open at line                                                                    |
| Unknown provider                     | At load (new)              | "not a provider", with the nearest name                                   | Change in form                                                                               |
| Unknown connection or catalog name   | At load (exists)           | As today, which is good text                                              | Pick one in form                                                                             |
| Key missing                          | At load (exists)           | "Key not set on this machine", and where it was looked for                | Enter key                                                                                    |
| Key rejected                         | First request, or Test     | The provider's words and status                                           | Replace key                                                                                  |
| Model id not offered to this account | Test, or the first 404     | "The account can call 37 models; this id is not one."                     | Pick from the list                                                                           |
| Endpoint not answering               | Test, or the first request | Refused, timed out or TLS, with the address                               | Edit address; Test                                                                           |
| Facts unspecified                    | Always                     | "unspecified", and what is assumed in its place                           | Set a value                                                                                  |
| Price unspecified                    | Always                     | "cost unspecified"; totals say "at least"                                 | Set a price                                                                                  |

A config error is counted where it helps: "5 models loaded, 1 skipped" in the status area and at `cn` start, with the skipped one a click or a command away.

## 5. Migration: ordered slices

Each row is one pull request. Sizes are estimates from reading, not from building.

| #   | Slice                                                                                                                                                                                                                                                                                                                                                                                                                      | Main files                                                                                                                                                                                                                                                                                                                                                                                                                                            | Risk                                                                                                                                                                                           | Verification                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`cn` stops inventing and hiding.** Unknown price is "unspecified" and totals say "at least" (F17). A config that fails to load is shown in the TUI and in headless, with file and line (F13, F15, F16). First run starts when a usable config exists; the environment-key rewrite is removed (F14)                                                                                                                       | `extensions/cli/src/stream/streamChatResponse.helpers.ts`, `util/sessionCost.ts`, `ui/components/BottomStatusBar.tsx`, `services/ServiceContainer.ts`, `ui/IntroMessage.tsx`, `config.ts`, `onboarding.ts`, `services/index.ts`, `CLIPlatformClient.ts`                                                                                                                                                                                               | Low. One behaviour change a script could notice: `ANTHROPIC_API_KEY` no longer edits `config.yaml`. Release note                                                                               | Unit tests per item, each seen failing first: unpriced model gives no dollar figure; a broken YAML gives a transcript line naming the line; an existing config skips the key prompt; a headless run with the variable set leaves the file's bytes unchanged |
| 2   | **The editor stops turning failures into empty lists.** `models/fetch` and `llm/listModels` return `{ models, error }`; the checklist shows the error (F2, F3). Unknown provider is a config error with the nearest name (F4). "None found" is reworded and shown only on the local path (F1). Bundled presets are not ticked after a failed listing (F6). The role-save and selection failures say their cause (F11, F12) | `core/core.ts`, `core/llm/fetchModels.ts`, `core/config/yaml/models.ts`, `core/protocol/core.ts`, `gui/src/components/ProviderSetup/StartScreen.tsx`, `fetchProviderModels.ts`, `ProviderSetupFlow.tsx`, `AssignModelsCard.tsx`, `extensions/intellij/.../MessageTypes.kt` if a message shape is listed there                                                                                                                                         | Low to medium: a protocol shape change. Keep the old return working for one release                                                                                                            | Core tests with a fetch that fails five ways; GUI tests that the text shown contains the host and the status; a config with `provider: bedrok` yields one error and the other models                                                                        |
| 3   | **A bad entry costs one model, not the config.** Validate `models`, accounts and catalog entries one by one; skip the bad one with field, value and line (F5). Report every issue, not the first. `cn config check` covers `providers.yaml` and `models.yaml` (D17). No stack trace in user text                                                                                                                           | `packages/config-yaml/src/load/unroll.ts`, `validation.ts`, `core/config/yaml/loadYaml.ts`, `core/config/ProfileLifecycleManager.ts`, `core/config/providers/providersFile.ts`, `modelsFile.ts`, `extensions/cli/src/commands/doctorConfig.ts`                                                                                                                                                                                                        | Medium. A config that failed loudly now loads in part; a person must not miss that. The count line in 4.12 is part of this slice                                                               | Loader tests: six models, one bad, five load and one error names the line. Same for each file. A file that does not parse at all is still fatal for that file only                                                                                          |
| 4   | **`connection/test` and `connection/listModels` for every provider**, with steps and the `fix` table; the wizard, the Connections rows and the Configure dialog call them with the real credential (F9, D2, D13). `cn test-connection` resolves accounts, catalog entries and `.env` (D16). Ollama lists installed models                                                                                                  | New `core/llm/connectionTest.ts`; `core/core.ts`, `core/protocol/core.ts`, `core/llm/llms/bedrockHelpers.ts`, `core/util/anthropicSurfaceTest.ts`, `gui/src/forms/BedrockConnectionTester.tsx`, `gui/src/components/ProviderSetup/testSteps.ts`, `useAutoTest.ts`, `extensions/cli/src/commands/testConnection.ts`, `testConnectionConfig.ts`                                                                                                         | Medium. Many providers, each with its own failure text. Start with Bedrock, Anthropic, OpenAI-compatible, Ollama, OpenRouter, Gemini; the rest get the five generic rows                       | Table-driven tests per provider and failure with recorded responses. The existing live Bedrock suite, run once, small, on the models the account has                                                                                                        |
| 5   | **Everything the wizard writes can be edited.** Catalog models are editable in full in Configure (D1). The account form gets the provider's own fields from the one field table, including Bedrock's (D3, D4). Editing an account changes it in place and says how many models that touches (F7). Fields that are not saved are not shown (F8). Files first, secret last, with undo (F10)                                  | `gui/src/components/ModelConfig/ModelConfigDialog.tsx`, `gui/src/pages/config/components/ProviderInstancesCard.tsx`, `ProvidersCard.tsx`, `gui/src/pages/AddNewModel/configs/providers.ts`, `core/config/providers/accountSetup.ts`, `core/config/providerSetup.ts`, `core/core.ts`                                                                                                                                                                   | Medium. `accountSetup.ts` is where a wrong merge loses a setting                                                                                                                               | The existing `ProviderSetupFlow.*.test.tsx` and `providerSetupUtils*.test.ts` stay green. New: edit each Bedrock field and read it back from the files; an account edit leaves exactly one account                                                          |
| 6   | **The Connections page and the one-screen Add.** The layout of 4.3 and 4.4: found-in-environment rows, Bedrock in the first row, the typed-id field (D6), embedding and reranking in the list (D7), roles with real defaults and "Add a model for this..." (D8), no Review step                                                                                                                                            | `gui/src/pages/config/sections/ModelsSection.tsx`, `gui/src/components/ProviderSetup/*`, `gui/src/pages/config/components/*`, `ModelRoleSelector.tsx`, `gui/src/forms/modelListUtils.ts`                                                                                                                                                                                                                                                              | Medium to high: the largest GUI change. Split by block if it grows: page first, Add second                                                                                                     | Component tests for each mockup state. Click counts asserted in tests: Bedrock in 4, detected local in 3, key change in 3                                                                                                                                   |
| 7   | **`cn provider` and `cn model`, `/providers`, `--model <name>`.** The account and catalog writers move to where `cn` can call them without the editor's message layer                                                                                                                                                                                                                                                      | `core/config/providers/accountSetup.ts` (extract), new `extensions/cli/src/commands/provider.ts`, `model.ts`, `ui/ProvidersScreen.tsx`, `commands/shared-options.ts`, `ui/components/ScreenContent.tsx`, `slashCommands.ts`                                                                                                                                                                                                                           | Medium. `cn mcp` is the pattern to follow (`commands/mcp.ts`)                                                                                                                                  | Command tests against a temp home: add, list, test with a fake server, set-key from stdin, use, remove; the files equal what the form writes for the same input                                                                                             |
| 8   | **One facts and prices file.** `facts.generated.json`, overrides, the refresh script, the one precedence function, `assumedContextLength()`, three-state tools, the vocabulary change, typed prices honoured everywhere (F18, F19), missing Bedrock rows filled or marked                                                                                                                                                  | `packages/llm-info/src/*`, new `scripts/refresh-model-facts.mjs`, `core/llm/utils/calculateRequestCost.ts`, `core/llm/providerModelLimits.ts`, `core/llm/toolSupport.ts`, `core/llm/autodetect.ts`, `core/llm/index.ts`, `core/util/modelPrice.ts`, `core/util/costOf.ts`, `gui/src/components/ProviderSetup/modelFacts.ts`, `gui/src/hooks/useTotalUsage.ts`, `useLLMSummary.ts`, `extensions/cli/src/util/tokenizer.ts`, `utils/modelCapability.ts` | High: prices and limits change under every model. Land it in two: the file and the reader with values identical to today's (a test compares old and new for every known id), then the removals | The equality test. `bedrockCataloguePrices.vitest.ts` rewritten as "priced or listed". A golden test of the Anthropic and Bedrock rows against dated source URLs                                                                                            |
| 9   | **Secrets: one order, honest storage labels, then the keychain.** The shared lookup module; the wizard's labels; the `cn` message; the wider plain-text migration; the Windows ACL. The keychain itself only if decision 1 says A                                                                                                                                                                                          | `core/config/yaml/LocalPlatformClient.ts`, `extensions/cli/src/CLIPlatformClient.ts`, `core/config/secretStorage.ts`, `core/util/secretsFile.ts`, `core/util/paths.ts`, `core/config/providers/providerInstances.ts`                                                                                                                                                                                                                                  | Medium for the order (an exported variable no longer beats `.env` in `cn` for a stored key: release note). High for the keychain (native module, packaging)                                    | Lookup tests with every pair of sources set. A packaging check on each platform before the keychain ships                                                                                                                                                   |
| 10  | **Bedrock ids as listed, one region resolver, the prefix price hint.** New connections store listed ids; `AWS_REGION` honoured and shown; `modelArn` wired or rejected                                                                                                                                                                                                                                                     | `core/llm/llms/Bedrock.ts`, `bedrockHelpers.ts`, `packages/openai-adapters/src/apis/Bedrock.ts`, `gui/src/pages/AddNewModel/configs/providers.ts`                                                                                                                                                                                                                                                                                                     | Medium. Old configs with `crossRegionInference` must send the same id as before                                                                                                                | A test per old setting that the sent id is unchanged. Live: one small request per id style                                                                                                                                                                  |
| 11  | **Import: environment, then other tools.** As 4.11, on the adapters of `import-from-other-tools.md`                                                                                                                                                                                                                                                                                                                        | `core/config/import/*` (new), the Add screen, `extensions/cli/src/commands/provider.ts`                                                                                                                                                                                                                                                                                                                                                               | Low. Read-only until Save                                                                                                                                                                      | Fixture files per tool; a test that no credential file is opened                                                                                                                                                                                            |
| 12  | **Usage record on disk, with cost, in both.** Per-day file, cost column, `cn /usage`, the connection row's health line                                                                                                                                                                                                                                                                                                     | `core/llm/ioRecord.ts`, `gui/src/pages/config/sections/ModelUsageRecord.tsx`, `extensions/cli/src/slashCommands.ts`, `infoScreen.ts`                                                                                                                                                                                                                                                                                                                  | Low                                                                                                                                                                                            | Record, restart, read; unpriced rows say "unspecified"                                                                                                                                                                                                      |

Order and dependencies: 1, 2 and 3 are independent and change no data model; they can land in any order and are worth having if nothing else follows. 4 needs 2's result shape. 5 needs nothing but is easier after 4. 6 needs 4 and 5. 7 needs 4 and the extraction in 5. 8 is independent and is the riskiest; it should not share a release with 6. 9's first half is independent. 10 needs 4. 11 needs 6 or 7. 12 needs 8 for the cost column.

Cleanup that rides along: `config/addModel` has no GUI caller and still says "Update the API key in the config file." (`core/core.ts:1969-1988`); `OnboardingLocalTab.tsx` is rendered only by its test; the hub login stubs and `--org` in `cn` (`auth/workos.ts:127-131`, `shared-options.ts:24-27`); the `saved-uri` branch in `configLoader.ts`; the fallback to hub slug `anthropic/claude-sonnet-4-6`, which can never resolve (`services/ConfigService.ts:32-39`). Each removal goes in the slice that touches its file.

## 6. Decisions for the owner

| #   | Decision                                                   | Options                                                                                                | Recommendation                                                                                                                                                            |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Where a key lives so that the editor and `cn` both find it | A: OS keychain from core. B: editor storage plus `.env` for `cn`, labelled honestly. C: `.env` for all | B now (slice 9, first half), A after a packaging check. Not C                                                                                                             |
| 2   | Lookup order when a name is both exported and stored       | Stored first (the editor today) or environment first (`cn` today)                                      | An explicit "environment variable" connection reads the environment. Otherwise stored first, in both. A stale export should not override a key just entered in a form     |
| 3   | A partly valid config                                      | Load the valid entries and report the rest, or refuse the file                                         | Load and report (slice 3), with the "5 loaded, 1 skipped" count always visible                                                                                            |
| 4   | Facts and prices at run time                               | Checked-in file only; or also a lookup when a model is unknown                                         | Checked-in only, plus a "Look up online" button that fills the form for the person to accept. Remove the automatic models.dev download                                    |
| 5   | Tools unspecified                                          | Treat as no tools; treat as tools and fall back on the first refusal; ask                              | Offer "Check with a real call" in the form and store the answer. Until checked: text tool calls for local servers, native for hosted providers, and say which was assumed |
| 6   | The bare Bedrock id's price                                | Regional (this fork, models.dev) or global (LiteLLM)                                                   | Keep regional: it matches the invoices `cost-counter.md` records for `us.`. Say "priced at the regional rate" on the row                                                  |
| 7   | Ollama's "models you could pull" list from ollama.com      | Keep as a second section; remove                                                                       | Remove from the model list. Installed models only. A link to the library is enough                                                                                        |
| 8   | Inline models                                              | Keep writing them somewhere; convert on edit; convert all at once                                      | Stop writing them. Convert when the person edits one, with one "Move all N to connections" action on the page. Never convert silently                                     |
| 9   | `cn` first run                                             | Ask for a key; show found credentials and let it be skipped                                            | The second. Never demand an Anthropic key                                                                                                                                 |
| 10  | The word for unknown                                       | "unspecified" everywhere; or keep the editor's four phrases                                            | "unspecified", with "not billed per token" kept as a fact                                                                                                                 |
| 11  | Does a `cn` default follow the editor's pick?              | Separate session picks, shared configured default; or one shared pick                                  | Separate picks, shared default (4.10)                                                                                                                                     |
| 12  | JetBrains                                                  | Same page in the shared GUI, with "Models per mode" and Edit unhidden; or leave as is                  | Same page. The two hidden controls (`MSec:166`, `MSec:206-220`) need a reason or should show. Not investigated here                                                       |

## 7. Not in this proposal

- Changing how any provider is called, or adding providers.
- Routes and fallback between accounts (built, `provider-model-config.md` C5), beyond `cn` honouring them, which belongs with slice 7.
- Hub or remote configs. D11 gets an honest message at the button and no more.
- Batch, flex and priority tiers in prices, which `cost-counter.md` lists as not built.
- A design for the JetBrains-only screens.

## 8. Open questions I could not settle from the code

- Whether `modelArn` is dead in core Bedrock, or reached through a path the search missed.
- Which of the Bedrock hints in `bedrockHelpers.ts` reach the listing path as opposed to the test path.
- Whether the editor's `.bin` secret files could be made readable by `cn` cheaply (the encryption key is in SecretStorage, so probably not), which would change decision 1.
- How many real configs still hold inline models. That decides how loud decision 8 should be.
- Whether a native keychain module can ship inside the `cn` package for every platform it supports.
