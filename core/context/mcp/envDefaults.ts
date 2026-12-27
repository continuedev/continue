/**
 * The editor variables a local MCP server of the person's own is given when
 * they are set. No imports: the settings page reads this list too.
 *
 * Only variables that say how to reach the network, where caches are and what
 * language and time to use. None changes which code runs, and none is meant to
 * hold a token, though a proxy address can carry a password, which is why a
 * server that came with a folder gets none of them.
 */
export const DEFAULT_ENV_PASSTHROUGH: readonly string[] = [
  // Proxy. Tools differ on which spelling they read
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  // Certificate authorities. A server with a `caBundlePath` gets the bundle
  // in the file variables and no SSL_CERT_DIR (stdioEnv.ts)
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
  // Runtime switches for the two above
  "NODE_USE_ENV_PROXY",
  "NODE_USE_SYSTEM_CA",
  "UV_SYSTEM_CERTS",
  "UV_NATIVE_TLS",
  // Language, time and scratch space
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  // Moved caches, so a launcher does not download everything again
  "UV_CACHE_DIR",
  "UV_PYTHON_CACHE_DIR",
  "XDG_CACHE_HOME",
  "npm_config_cache",
];
