import { ChevronDownIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import type { MCPServerStatus } from "core";
import { useContext, useEffect, useState } from "react";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useAppDispatch } from "../../../redux/hooks";
import { setMcpShownStates } from "../../../redux/slices/configSlice";
import {
  mcpCallRows,
  mcpConnectionRows,
  type McpDetailRow,
} from "./mcpDetailRows";

/*
  "Details" on an MCP server's card, closed until asked for: the connection
  and the calls, from the counts core keeps in memory since the editor
  started. While it is open it asks core for them once a second (mcp/getStates);
  closed, it asks for nothing.
*/

export const MCP_DETAILS_REFRESH_MS = 1000;

function Table({ caption, rows }: { caption: string; rows: McpDetailRow[] }) {
  return (
    <table className="w-full border-collapse text-xs">
      <caption className="pb-0.5 text-left font-medium text-foreground">
        {caption}
      </caption>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="align-top">
            <th
              scope="row"
              className="w-2/5 py-0.5 pr-2 text-left font-normal text-description"
            >
              {row.label}
            </th>
            <td
              className="py-0.5 break-words whitespace-pre-wrap"
              data-testid={`mcp-detail-${row.key}`}
            >
              {row.value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function McpServerDetails({ server }: { server: MCPServerStatus }) {
  const ideMessenger = useContext(IdeMessengerContext);
  const dispatch = useAppDispatch();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const panelId = `mcp-details-${server.id}`;

  useEffect(() => {
    if (!open) return;
    let over = false;
    const refresh = async () => {
      try {
        const res = await ideMessenger.request("mcp/getStates", undefined);
        if (over) return;
        if (res.status === "success") dispatch(setMcpShownStates(res.content));
      } catch {
        // The counts shown stay; the next tick asks again
      }
      if (!over) setNow(Date.now());
    };
    void refresh();
    const timer = setInterval(() => void refresh(), MCP_DETAILS_REFRESH_MS);
    return () => {
      over = true;
      clearInterval(timer);
    };
  }, [open, ideMessenger, dispatch]);

  return (
    <div className="mx-2 mt-2" data-testid="mcp-server-details">
      <button
        type="button"
        className="flex cursor-pointer items-center gap-x-1 border-none bg-transparent p-0 text-xs text-description"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setNow(Date.now());
          setOpen(!open);
        }}
      >
        {open ? (
          <ChevronDownIcon className="h-3 w-3" />
        ) : (
          <ChevronRightIcon className="h-3 w-3" />
        )}
        Details
      </button>
      {open && (
        <div id={panelId} className="mt-1 space-y-2">
          <Table caption="Connection" rows={mcpConnectionRows(server, now)} />
          <Table
            caption="Calls, since the editor started"
            rows={mcpCallRows(server.health)}
          />
          <div className="text-2xs text-description">
            Kept in memory only, and reset when the editor restarts. No
            arguments and no results are kept.
          </div>
        </div>
      )}
    </div>
  );
}
