// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Editor } from "@tiptap/react";
import { ReactRenderer } from "@tiptap/react";
import type {
  ContextProviderDescription,
  ContextSubmenuItem,
  ContextSubmenuItemWithProvider,
} from "core";
import type { RefObject } from "react";
import tippy from "tippy.js";
import type { IIdeMessenger } from "../../../../context/IdeMessenger";
import type { AppDispatch } from "../../../../redux/store";
import AtMentionDropdown from "../../AtMentionDropdown";
import type {
  ComboBoxItem,
  ComboBoxItemType,
  ComboBoxSubAction,
} from "../../types";
import { TIPPY_DIV_ID } from "../TipTapEditor";
import { SlashCommand } from "../extensions/SlashCommand";

function getSuggestion(
  // TipTap の suggestion.items は同期配列と Promise の両方を受け付ける
  items: (props: { query: string }) => ComboBoxItem[] | Promise<ComboBoxItem[]>,
  enterSubmenu: (editor: Editor, providerId: string) => void = (_editor) => {
    // no-op: 既定値ではサブメニューを開かない
  },
  onClose: () => void = () => {
    // no-op: 既定値では閉じる処理しない
  },
  onOpen: () => void = () => {
    // no-op: 既定値では開く処理しない
  },
) {
  return {
    items,
    allowSpaces: true,
    render: () => {
      let component: any;
      let popup: any;

      const onExit = () => {
        popup?.[0]?.destroy();
        component?.destroy();
        onClose();
      };

      return {
        onStart: (props: any) => {
          component = new ReactRenderer(AtMentionDropdown, {
            props: { ...props, enterSubmenu, onClose: onExit },
            editor: props.editor,
          });

          if (!props.clientRect) {
            console.log("no client rect");
            return;
          }

          const container = document.getElementById(TIPPY_DIV_ID);

          if (!container) {
            console.log("no container");
            return;
          }

          popup = tippy("body", {
            getReferenceClientRect: props.clientRect,
            appendTo: () => container,
            content: component.element,
            showOnCreate: true,
            interactive: true,
            trigger: "manual",
            placement: "bottom-start",
            maxWidth: `${window.innerWidth - 24}px`,
          });

          onOpen();
        },

        onUpdate(props: any) {
          component.updateProps({ ...props, enterSubmenu });

          if (!props.clientRect) {
            return;
          }

          popup[0].setProps({
            getReferenceClientRect: props.clientRect,
          });
        },

        onKeyDown(props: any) {
          if (props.event.key === "Escape") {
            popup[0].hide();

            return true;
          }

          return component.ref?.onKeyDown(props);
        },

        onExit,
      };
    },
  };
}

function getSubActionsForSubmenuItem(
  item: ContextSubmenuItem & { providerTitle: string },
  ideMessenger: IIdeMessenger,
): ComboBoxSubAction[] | undefined {
  if (item.providerTitle === "docs") {
    return [
      {
        label: "ドキュメントを削除",
        icon: "trash",
        action: () => {
          ideMessenger.post("context/removeDocs", { startUrl: item.id });
        },
      },
    ];
  }

  return undefined;
}

export function getContextProviderDropdownOptions(
  availableContextProvidersRef: RefObject<ContextProviderDescription[]>,
  getSubmenuContextItemsRef: RefObject<
    (
      providerTitle: string | undefined,
      query: string,
    ) => ContextSubmenuItemWithProvider[]
  >,
  enterSubmenu: (editor: Editor, providerId: string) => void,
  onClose: () => void,
  onOpen: () => void,
  inSubmenu: RefObject<string | undefined>,
  ideMessenger: IIdeMessenger,
) {
  const items = ({ query }: { query: string }) => {
    if (inSubmenu.current) {
      const results = getSubmenuContextItemsRef.current(
        inSubmenu.current,
        query,
      );
      return results.map((result) => {
        return {
          ...result,
          label: result.title,
          type: inSubmenu.current as ComboBoxItemType,
          query: result.id,
          subActions: getSubActionsForSubmenuItem(result, ideMessenger),
        };
      });
    }

    const contextProviderMatches: ComboBoxItem[] =
      availableContextProvidersRef.current
        ?.filter(
          (provider) =>
            provider.title.toLowerCase().startsWith(query.toLowerCase()) ||
            provider.displayTitle.toLowerCase().startsWith(query.toLowerCase()),
        )
        .map((provider): ComboBoxItem => ({
          description: provider.description,
          id: provider.title,
          title: provider.displayTitle,
          label: provider.displayTitle,
          renderInlineAs: provider.renderInlineAs,
          type: "contextProvider",
          contextProvider: provider,
        }))
        .sort((c, _) => (c.id === "file" ? -1 : 1)) || [];

    if (contextProviderMatches.length) {
      contextProviderMatches.push({
        title: "追加方法",
        type: "action",
        action: () => {
          ideMessenger.post(
            "openUrl",
            "https://docs.continue.dev/customize/deep-dives/custom-providers",
          );
        },
        description: "",
      });
      return contextProviderMatches;
    }

    // No provider matches -> search all providers
    const results = getSubmenuContextItemsRef.current(undefined, query);
    return results.map((result) => {
      return {
        ...result,
        label: result.title,
        type: result.providerTitle as ComboBoxItemType,
        query: result.id,
        icon: result.icon,
      };
    });
  };

  return getSuggestion(items, enterSubmenu, onClose, onOpen);
}

export function getSlashCommandDropdownOptions(
  availableSlashCommandsRef: RefObject<ComboBoxItem[]>,
  onClose: () => void,
  onOpen: () => void,
  ideMessenger: IIdeMessenger,
  _dispatch: AppDispatch,
  _inputId: string,
) {
  const items = ({ query }: { query: string }) => {
    const options = [...availableSlashCommandsRef.current];

    const filteredCommands =
      query.length > 0
        ? options.filter((slashCommand) => {
            const sc = slashCommand.title.toLowerCase();
            const iv = query.toLowerCase();
            return sc.startsWith(iv);
          })
        : options;

    const commandItems = (filteredCommands || []).map(
      (provider): ComboBoxItem => ({
        description: provider.description,
        id: provider.title,
        title: provider.title,
        label: provider.title,
        type: provider.type ?? SlashCommand.name,
        content: provider.content,
        action: provider.action,
      }),
    );

    if (query.length === 0 && commandItems.length === 0) {
      commandItems.push({
        title: "プロンプトを作成",
        type: "action",
        action: () => {
          void ideMessenger.request("config/addLocalWorkspaceBlock", {
            blockType: "prompts",
          });
        },
        description: "",
        id: "",
        label: "",
        content: "",
      });
    }

    return commandItems;
  };
  return getSuggestion(items, undefined, onClose, onOpen);
}
