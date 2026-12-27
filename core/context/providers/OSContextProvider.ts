// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import os from "os";

import type {
  ContextItem,
  ContextProviderDescription,
  ContextProviderExtras,
} from "../../index.js";
import { BaseContextProvider } from "../index.js";

class OSContextProvider extends BaseContextProvider {
  static description: ContextProviderDescription = {
    title: "os",
    displayTitle: "OS",
    description: "OSとCPUの情報",
    type: "normal",
  };

  getContextItems(
    _query: string,
    _extras: ContextProviderExtras,
  ): Promise<ContextItem[]> {
    const cpu = os.arch();
    const platform = os.platform();
    return Promise.resolve([
      {
        description: "OSとCPU",
        content: `${
          platform === "win32" ? "Windows" : platform
        } 上で ${cpu}を使用して動作しています。`,
        name: "OS",
      },
    ]);
  }
}

export default OSContextProvider;
