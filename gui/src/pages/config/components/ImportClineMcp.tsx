import type {
  McpImportPreviewServer,
  McpImportPreviewSource,
  McpImportResult,
} from "core/config/importClineMcp";
import { useContext, useEffect, useState } from "react";
import { Button } from "../../../components/ui";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useAppDispatch } from "../../../redux/hooks";
import { setDialogMessage, setShowDialog } from "../../../redux/slices/uiSlice";

const SKIP_LABELS: Record<string, string> = {
  duplicate: "already configured",
  disabled: "disabled in the source",
  invalid: "invalid entry",
  "needs-attention": "needs attention",
  blocked: "blocked by a safety check",
  "unsupported-transport": "unsupported transport",
};

function ImportDialog({ sources }: { sources: McpImportPreviewSource[] }) {
  const ideMessenger = useContext(IdeMessengerContext);
  const dispatch = useAppDispatch();

  const [sourcePath, setSourcePath] = useState(sources[0].path);
  const source = sources.find((s) => s.path === sourcePath) ?? sources[0];
  const importable = source.servers.filter((s) => s.status === "new");
  const needsReason = (status: string) =>
    status === "needs-attention" || status === "blocked";
  const stuck = source.servers.filter((s) => needsReason(s.status));
  const skipped = source.servers.filter(
    (s) => s.status !== "new" && !needsReason(s.status),
  );

  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [storeSecrets, setStoreSecrets] = useState(true);
  const [secureAvailable, setSecureAvailable] = useState(false);
  const [useSecure, setUseSecure] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<McpImportResult>();
  /** The person is looking at what would start, before anything is saved. */
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    void ideMessenger
      .request("config/getProviderSetup", undefined)
      .then((res) => {
        if (res.status === "success") {
          setSecureAvailable(res.content.secureStorageAvailable);
          setUseSecure(res.content.preferredKeyStorage === "secure");
        }
      })
      .catch(() => {});
  }, [ideMessenger]);

  const chosen = importable.filter((s) => !unchecked.has(s.name));
  const secretNames = chosen.flatMap((s) => s.secretNames);
  const moves = chosen.flatMap((s) =>
    s.moved.map((m) => `${s.name}: ${m.where} to ${m.secretName}`),
  );

  // As in the add dialog: saving a command starts it, so it is shown first.
  // A folder's server would also start for every project from then on.
  const toStart = chosen.filter((s) => s.transport === "stdio" || s.folderFile);

  function close() {
    dispatch(setShowDialog(false));
    dispatch(setDialogMessage(undefined));
  }

  async function runImport() {
    setConfirming(false);
    setBusy(true);
    try {
      const res = await ideMessenger.request("config/importMcpServers", {
        sourcePath: source.path,
        names: chosen.map((s) => s.name),
        storeSecrets,
        storage: secureAvailable && useSecure ? "secure" : "env",
      });
      setResult(
        res.status === "success"
          ? res.content
          : {
              imported: [],
              skipped: [],
              secretsStored: [],
              secretsPending: [],
              warnings: [],
              error: res.error,
            },
      );
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="p-4 pt-0">
        <h1 className="mb-2 text-center text-xl">Import MCP servers</h1>
        {result.error ? (
          <p className="text-sm text-error">{result.error}</p>
        ) : (
          <p className="text-sm">
            Imported {result.imported.length} server
            {result.imported.length === 1 ? "" : "s"}:{" "}
            {result.imported.join(", ")}.
          </p>
        )}
        {result.secretsStored.length > 0 && (
          <p className="text-sm break-words">
            Stored {result.secretsStored.length} credential
            {result.secretsStored.length === 1 ? "" : "s"}:{" "}
            {result.secretsStored.join(", ")}.
          </p>
        )}
        {result.skipped
          .filter((s) => s.reason === "needs-attention")
          .map((s) => (
            <p key={s.name} className="text-sm break-words text-warning">
              Not imported, {s.name}: {s.detail}.
            </p>
          ))}
        {result.secretsPending.length > 0 && (
          <p className="text-sm text-warning">
            Still needs a value: {result.secretsPending.join(", ")}. Add them in
            ~/.continuous/.env or through secure storage.
          </p>
        )}
        {result.warnings.map((w) => (
          <p key={w} className="text-xs text-warning">
            {w}
          </p>
        ))}
        <div className="flex justify-end">
          <Button onClick={close}>Close</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 pt-0">
      <h1 className="mb-2 text-center text-xl">Import MCP servers</h1>
      <label className="mb-2 flex items-center gap-2 text-sm">
        Import from
        <select
          className="min-w-0 flex-1"
          value={sourcePath}
          onChange={(e) => {
            setSourcePath(e.target.value);
            setUnchecked(new Set());
            setConfirming(false);
          }}
        >
          {sources.map((s) => (
            <option key={s.path} value={s.path}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {(source.files ?? [source.path]).map((file) => (
        <p key={file} className="m-0 text-xs break-all text-description">
          {file}
        </p>
      ))}

      {source.error && <p className="text-sm text-error">{source.error}</p>}
      {importable.length === 0 && !source.error && (
        <p className="text-sm">
          There is nothing new to import from this file.
        </p>
      )}
      {importable.map((s: McpImportPreviewServer) => (
        <label key={s.name} className="flex items-start gap-2 py-0.5 text-sm">
          <input
            type="checkbox"
            checked={!unchecked.has(s.name)}
            onChange={(e) => {
              const next = new Set(unchecked);
              if (e.target.checked) next.delete(s.name);
              else next.add(s.name);
              setUnchecked(next);
              setConfirming(false);
            }}
          />
          <span className="min-w-0">
            {s.name}{" "}
            <span className="text-description">
              ({s.transport ?? "transport unspecified"})
            </span>
            {s.allowedToolCount > 0 && (
              <span className="text-description">
                {" "}
                , {s.allowedToolCount} auto-approved tool
                {s.allowedToolCount === 1 ? "" : "s"}
              </span>
            )}
            {s.launch && (
              <code className="block text-2xs break-all">{s.launch}</code>
            )}
            {s.folderFile && (
              <span className="block text-xs break-all text-warning">
                From a file in this folder ({s.folderFile}). Once imported it
                starts for every project.
              </span>
            )}
            {!!s.references?.length && (
              <span className="block text-xs break-words text-warning">
                Is given your stored secrets: {s.references.join(", ")}.
              </span>
            )}
            {[...(s.warnings ?? []), ...(s.notes ?? [])].map((w) => (
              <span
                key={w}
                className="block text-xs break-words text-description"
              >
                {w}
              </span>
            ))}
          </span>
        </label>
      ))}
      {skipped.length > 0 && (
        <p className="mt-2 text-xs text-description">
          Skipped:{" "}
          {skipped
            .map((s) => `${s.name} (${SKIP_LABELS[s.status] ?? s.status})`)
            .join(", ")}
        </p>
      )}

      {stuck.map((s) => (
        <p key={s.name} className="mt-2 text-xs break-words text-warning">
          {s.name}: {s.detail}.
        </p>
      ))}

      {secretNames.length > 0 && (
        <div className="mt-3 text-sm">
          <p className="mb-1">
            Credentials ({secretNames.join(", ")}) are never written to
            config.yaml. It will refer to them as{" "}
            <code>{"${{ secrets.NAME }}"}</code>.
          </p>
          <ul className="mb-1 pl-4 text-xs break-words text-description">
            {moves.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={storeSecrets}
              onChange={(e) => setStoreSecrets(e.target.checked)}
            />
            Store the credential values now
          </label>
          {storeSecrets && secureAvailable && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={useSecure}
                onChange={(e) => setUseSecure(e.target.checked)}
              />
              Use the editor's secure storage (otherwise ~/.continuous/.env)
            </label>
          )}
        </div>
      )}

      <p className="mt-3 mb-0 text-xs text-description">
        No tool of an imported server is offered to the model until you approve
        it on the server's card.
      </p>

      {confirming ? (
        <div
          className="mt-2 text-sm"
          role="alertdialog"
          aria-label="Start these servers"
        >
          <p className="mb-1">
            Importing starts these, now and each time the editor opens:
          </p>
          <ul className="my-1 pl-4 text-xs break-all">
            {toStart.map((s) => (
              <li key={s.name}>
                {s.name}: <code>{s.launch}</code>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Not now
            </Button>
            <Button onClick={runImport}>Import and start</Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              toStart.length ? setConfirming(true) : void runImport()
            }
            disabled={busy || chosen.length === 0}
          >
            Import {chosen.length || ""}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * "Import from…" action for the MCP section. Shown only when another tool's
 * settings file with servers is found.
 */
export function ImportClineMcpButton() {
  const ideMessenger = useContext(IdeMessengerContext);
  const dispatch = useAppDispatch();
  const [sources, setSources] = useState<McpImportPreviewSource[]>([]);

  useEffect(() => {
    let cancelled = false;
    void ideMessenger
      .request("config/previewMcpImport", undefined)
      .then((res) => {
        if (!cancelled && res.status === "success") {
          setSources(res.content.sources.filter((s) => s.servers.length > 0));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ideMessenger]);

  if (sources.length === 0) return null;

  return (
    <Button
      variant="outline"
      size="sm"
      data-testid="import-cline-mcp"
      onClick={() => {
        dispatch(setDialogMessage(<ImportDialog sources={sources} />));
        dispatch(setShowDialog(true));
      }}
    >
      Import from…
    </Button>
  );
}
