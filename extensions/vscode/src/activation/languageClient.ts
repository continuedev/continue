// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * If we wanted to run or use another language server from our extension, this is how we would do it.
 */

import * as path from "node:path";

import { type ExtensionContext } from "vscode";
import {
  LanguageClient,
  type LanguageClientOptions,
  type ServerOptions,
  State,
  type StateChangeEvent,
} from "vscode-languageclient/node";

import { getExtensionUri } from "../util/vscode";

let client: LanguageClient | undefined;

export function startLanguageClient(context: ExtensionContext) {
  client = startPythonLanguageServer(context);
  void client.start();
}

export async function makeRequest(
  method: string,
  param: unknown,
): Promise<unknown> {
  if (!client) {
    return;
  } else if (client.state === State.Starting) {
    // 代入可能性のある module 変数の narrow は callback 内で失われるため局所コピーで受ける
    const activeClient = client;
    return new Promise((resolve, reject) => {
      const stateListener = activeClient.onDidChangeState(
        (e: StateChangeEvent) => {
          if (e.newState === State.Running) {
            stateListener.dispose();
            resolve(activeClient.sendRequest(method, param));
          } else if (e.newState === State.Stopped) {
            stateListener.dispose();
            reject(new Error("Language server stopped unexpectedly"));
          }
        },
      );
    });
  } else {
    return client.sendRequest(method, param);
  }
}

export function deactivate(): Thenable<void> | undefined {
  if (!client) {
    return undefined;
  }
  return client.stop();
}

function startPythonLanguageServer(_context: ExtensionContext): LanguageClient {
  const extensionPath = getExtensionUri().fsPath;
  const command = `cd ${path.join(
    extensionPath,
    "scripts",
  )} && source ${path.join("env", "bin", "activate.fish")} && python -m pyls`;
  const serverOptions: ServerOptions = {
    command: command,
    args: ["-vv"],
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: ["python"],
    synchronize: {
      configurationSection: "pyls",
    },
  };
  return new LanguageClient(command, serverOptions, clientOptions);
}
