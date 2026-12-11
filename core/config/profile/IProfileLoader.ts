// ProfileHandlers manage the loading of a config, allowing us to abstract over different ways of getting to a AivenueConfig

import { ConfigResult } from "@aivenue/config-yaml";
import { AivenueConfig } from "../../index.js";
import { ProfileDescription } from "../ProfileLifecycleManager.js";

// After we have the AivenueConfig, the ConfigHandler takes care of everything else (loading models, lifecycle, etc.)
export interface IProfileLoader {
  description: ProfileDescription;
  doLoadConfig(): Promise<ConfigResult<AivenueConfig>>;
  setIsActive(isActive: boolean): void;
}
