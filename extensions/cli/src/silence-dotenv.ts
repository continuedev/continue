// File name: silence-dotenv.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * dotenv v18 logs "injected env" messages unless quiet mode is enabled.
 * This module has no imports so it can be evaluated before bundled dependencies.
 */
process.env.DOTENV_CONFIG_QUIET = "true";
