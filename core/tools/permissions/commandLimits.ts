/**
 * Every cap on how much of a command (or an MCP call) a permission check
 * reads, in one table. A cap may add caution; it never removes a refusal and
 * never turns an ask into an allow. corpus/limits.vitest.ts lowers each one
 * and pads past it, and does not compile until a new cap has its padding.
 */
export const COMMAND_LIMITS = {
  /** Every suffix of the words is written out while they all fit in this many characters */
  fullChars: 400_000,
  /** Past that, the suffixes a check asks for must fit in this many */
  gatedChars: 1_000_000,
  /** Commands, parts and nested scripts read, in characters */
  readChars: 8_000_000,
  /** And in number */
  readCount: 100_000,
  /** Brackets, or `=` in one unbroken word: see `tooNestedToRead` */
  openers: 20_000,
  /** Scripts and substitutions inside one another that rules are read into */
  candidateDepth: 4,
  /** Brace groups in one word that are expanded */
  braceGroups: 64,
  /** Nested scripts read for assignments */
  envDepth: 4,
  /** Nested groups read for a download that runs */
  fetchDepth: 6,
  /** Nested substitutions scanned */
  substitutionNest: 24,
  /** Launchers (`env`, `sudo`, `timeout`) peeled off one another */
  launcherPeel: 8,
  /** Characters of a command that can be vouched as only reading */
  readOnlyChars: 10_000,
  /** git config files followed before a command is vouched */
  gitConfigReads: 32,
  /** Characters of searching spent telling which candidates only read */
  selfProtectSearch: 2_000_000_000,
  /** Readings of the 8.3 names in one path */
  lockedPathVariants: 256,
  /** Depth of an MCP call's arguments */
  mcpArgDepth: 12,
  /** Strings in an MCP call's arguments */
  mcpArgStrings: 2_000,
  /** Values (strings, numbers, objects, arrays) of an MCP call's arguments read for paths */
  mcpArgNodes: 1_000_000,
  /** Different paths in an MCP call's arguments judged */
  mcpArgPaths: 2_000,
  /** Looks at the disk spent following links in the paths of one MCP call */
  mcpArgDiskReads: 20_000,
  /** Schemas that describe one argument of an MCP tool (`anyOf`, `$ref`...) that are joined */
  mcpSchemaAlternatives: 256,
};
