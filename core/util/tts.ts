// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChildProcess } from "child_process";
import { exec } from "child_process";
import os from "node:os";

import { removeCodeBlocksAndTrim } from ".";

import type { FromCoreProtocol, ToCoreProtocol } from "../protocol";
import type { IMessenger } from "../protocol/messenger";

// The amount of time before a process is declared
// a zombie after executing .kill()
const ttsKillTimeout = 5000;

/**
 * Cleans a message text to safely be used in 'exec' context on host.
 *
 * Return modified message text.
 */
export function sanitizeMessageForTTS(message: string): string {
  message = removeCodeBlocksAndTrim(message);

  // completion は _formatChatMessage によりチャンクごとに "<assistant>" などの
  // ロールマーカーが付与されて構築される。山括弧だけ除去するとロール語だけが残り、
  // TTS がロールを何度も読み上げるため、マーカー自体を先に除去する。
  message = message.replace(/<\/?(user|assistant|system|thinking|tool)>/g, " ");

  // Remove or replace problematic characters
  message = message
    .replace(/"/g, "")
    .replace(/`/g, "")
    .replace(/\$/g, "")
    .replace(/\\/g, "")
    .replace(/[&|;()<>]/g, "");

  message = message.trim().replace(/\s+/g, " ");

  return message;
}

export class TTS {
  static os: string | undefined = undefined;
  static handle: ChildProcess | undefined = undefined;
  static messenger: IMessenger<ToCoreProtocol, FromCoreProtocol>;

  static async read(message: string) {
    message = sanitizeMessageForTTS(message);

    try {
      // Kill any active TTS processes
      await TTS.kill();
    } catch (e) {
      console.warn("Error killing TTS process: ", e);
      return;
    }

    switch (TTS.os) {
      case "darwin":
        TTS.handle = exec(`say "${message}"`);
        break;
      case "win32":
        // Replace single quotes on windows
        TTS.handle = exec(
          `powershell -Command "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${message.replace(
            /'/g,
            "''",
          )}')"`,
        );
        break;
      case "linux":
        TTS.handle = exec(`espeak "${message}"`);
        break;
      default:
        console.log(
          "Text-to-speech is not supported on this operating system.",
        );
        return;
    }

    void TTS.messenger.request("setTTSActive", true);

    TTS.handle?.once("exit", () => {
      void TTS.messenger.request("setTTSActive", false);
    });
  }

  static async kill(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Only kill a TTS process if it's still running
      if (TTS.handle?.exitCode === null) {
        // Use a timeout in case of zombie processes
        const killTimeout: NodeJS.Timeout = setTimeout(() => {
          // reject の理由は Error にする（prefer-promise-reject-errors）。
          reject(new Error(`Unable to kill TTS process: ${TTS.handle?.pid}`));
        }, ttsKillTimeout);

        // Resolve our promise once the program has exited
        TTS.handle.once("exit", () => {
          clearTimeout(killTimeout);
          TTS.handle = undefined;
          resolve();
        });

        TTS.handle.kill();
      } else {
        resolve();
      }
    });
  }

  static setup(): Promise<void> {
    TTS.os = os.platform();
    return Promise.resolve();
  }
}
