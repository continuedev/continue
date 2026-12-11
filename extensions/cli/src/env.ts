import * as os from "os";
import * as path from "path";

import dotenv from "dotenv";

dotenv.config();

export const env = {
  apiBase: process.env.AIVENUE_API_BASE ?? "https://api.aivenue.dev/",
  aivenueHome:
    process.env.AIVENUE_GLOBAL_DIR || path.join(os.homedir(), ".aivenue"),
};
