import { ContinueConfig, ILLM } from "../index.js";

/**
 * True when this autocomplete model is also a chat model: same instance, or
 * the same title. YAML loading puts one instance on every role list it has.
 */
function isChatModel(model: ILLM, chatModels: ILLM[]): boolean {
  return chatModels.some(
    (chat) =>
      chat === model ||
      (chat.title === model.title &&
        chat.model === model.model &&
        chat.providerName === model.providerName),
  );
}

/**
 * Tab needs a model that can answer while the person is still typing. When
 * the selected autocomplete model is also a chat model and a model listed
 * only for autocomplete exists, use that dedicated model.
 *
 * A config can give the chat model the autocomplete role as well (a second
 * `from:` block, or a picker click). Default selection is the first model
 * with the role, so a dedicated coder listed first is already chosen; this
 * still corrects a later pick of the chat model, which on a local server
 * makes every keystroke wait on a chat-sized generation.
 *
 * A person who wants the chat model for Tab and has no dedicated
 * autocomplete model still gets the chat model.
 */
export function pickAutocompleteModel(
  selected: ILLM | undefined,
  config: Pick<ContinueConfig, "modelsByRole"> | undefined,
): ILLM | undefined {
  // No selected model: the role is off, or config has not chosen one.
  if (!selected) {
    return undefined;
  }

  if (!config) {
    return selected;
  }

  const autocompleteModels = config.modelsByRole.autocomplete ?? [];
  const chatModels = config.modelsByRole.chat ?? [];
  const dedicated = autocompleteModels.filter(
    (model) => !isChatModel(model, chatModels),
  );

  if (dedicated.length === 0) {
    return selected;
  }

  if (isChatModel(selected, chatModels)) {
    return (
      dedicated.find((model) => model.autocompleteOptions !== undefined) ??
      dedicated[0]
    );
  }

  return selected;
}
