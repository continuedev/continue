const path = require("path");
process.env.AIVENUE_DEVELOPMENT = true;

process.env.AIVENUE_GLOBAL_DIR = path.join(
  process.env.PROJECT_DIR,
  "extensions",
  ".aivenue-debug",
);

require("./out/index.js");
