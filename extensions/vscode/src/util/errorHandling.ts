import { ILLM } from "core";
import { isModelInstaller } from "core/llm";
import { localServerFixFor } from "core/llm/localServerError";
import * as vscode from "vscode";

const notified = new WeakSet<Error>();

/**
 * Marks an error the person has already been told about, so that passing it
 * on (to the webview protocol, for the tool result) does not notify again.
 */
export function alreadyNotified<T>(error: T): T {
  if (error instanceof Error) notified.add(error);
  return error;
}

/**
 * @param error Handles common LLM errors. Currently handles Ollama and Lemonade-related errors.
 * @returns true if error is handled, false otherwise
 */
export async function handleLLMError(error: unknown): Promise<boolean> {
  if (!error || !(error instanceof Error) || !error.message) {
    return false;
  }
  if (notified.has(error)) {
    return false;
  }

  // Handle Lemonade errors
  if (error.message.toLowerCase().includes("lemonade")) {
    let message: string = error.message;
    let options: string[] | undefined;

    // For Windows, offer to start Lemonade if it's installed but not running
    if (
      process.platform === "win32" &&
      localServerFixFor(message) === "start-lemonade"
    ) {
      options = ["Start Lemonade", "Setup Instructions"];
    } else {
      // For all other cases (Linux, not installed, etc.), direct to setup instructions
      options = ["Setup Instructions"];
    }

    vscode.window.showErrorMessage(message, ...options).then((val) => {
      if (val === "Setup Instructions") {
        vscode.env.openExternal(vscode.Uri.parse("https://lemonade-server.ai"));
      } else if (val === "Start Lemonade") {
        vscode.commands.executeCommand("continuous.startLocalLemonade");
      }
    });
    return true;
  }

  // Handle Ollama errors
  if (!error.message.toLowerCase().includes("ollama")) {
    return false;
  }
  let message: string = error.message;
  let options: string[] | undefined;
  let modelName = undefined;
  // Core's sentence for an Ollama on this machine that did not answer
  const fix = localServerFixFor(message);
  if (fix === "download-ollama") {
    options = ["Download Ollama"];
  } else if (fix === "start-ollama") {
    options = ["Start Ollama"]; // We want "Start" to be the only choice
  } else if (message.includes("ollama run") && "llm" in error) {
    //extract model name from error message matching the pattern "ollama run <model-name>"
    modelName = message.match(/`ollama run (.*)`/)?.[1];
    const llm = error.llm as ILLM;
    if (isModelInstaller(llm) && (await llm.isInstallingModel(modelName!))) {
      console.log(`${llm.providerName} already installing ${modelName}`);
      return false;
    }
    message = `Model "${modelName}" is not found in Ollama. You need to install it.`;
    options = [`Install Model`];
  }
  if (options === undefined) {
    console.log("Found an unhandled Ollama error: ", message);
    return false;
  }

  vscode.window.showErrorMessage(message, ...options).then((val) => {
    if (val === "Download Ollama") {
      vscode.env.openExternal(vscode.Uri.parse("https://ollama.ai/download"));
    } else if (val === "Start Ollama") {
      vscode.commands.executeCommand("continuous.startLocalOllama");
    } else if (val === "Install Model" && "llm" in error) {
      //Eventually, we might be able to support installing models for other LLM providers than Ollama
      vscode.commands.executeCommand(
        "continuous.installModel",
        modelName,
        error.llm,
      );
    }
  });
  return true;
}
