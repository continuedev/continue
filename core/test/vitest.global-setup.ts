import fs from "fs";
import path from "path";

// Sets up the GLOBAL directory for testing - equivalent to ~/.aivenue
// IMPORTANT: the AIVENUE_GLOBAL_DIR environment variable is used in utils/paths for getting all local paths
export default async function () {
  process.env.AIVENUE_GLOBAL_DIR = path.join(__dirname, ".aivenue-test");
  if (fs.existsSync(process.env.AIVENUE_GLOBAL_DIR)) {
    fs.rmSync(process.env.AIVENUE_GLOBAL_DIR, {
      recursive: true,
      force: true,
    });
  }
}
