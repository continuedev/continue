import {
  ConvertedServer,
  convertServer,
  isSkipped,
  SkippedServer,
} from "../importClineMcp";

import { ImportScope, NeutralServer } from "./adapter";

export interface NeutralConversion {
  servers: (ConvertedServer & {
    references: string[];
    notes: string[];
    scope: ImportScope;
    sourcePath: string;
  })[];
  skipped: SkippedServer[];
}

/**
 * Turn what an adapter read into the servers the importer writes. A server
 * that needs attention is listed as skipped with the reason, never written
 * half-translated. Names already in config.yaml are skipped as duplicates.
 */
export function convertNeutral(
  neutral: NeutralServer[],
  existingNames: Iterable<string>,
): NeutralConversion {
  const seen = new Set([...existingNames].map((n) => n.trim().toLowerCase()));
  const taken = new Set<string>();
  const servers: NeutralConversion["servers"] = [];
  const skipped: SkippedServer[] = [];
  for (const n of neutral) {
    const key = n.name.trim().toLowerCase();
    if (seen.has(key)) {
      skipped.push({ name: n.name, reason: "duplicate" });
      continue;
    }
    if (n.attention.length > 0) {
      skipped.push({
        name: n.name,
        reason: "needs-attention",
        detail: n.attention.join("; "),
      });
      continue;
    }
    const result = convertServer(n.name, n.entry, taken);
    if (isSkipped(result)) {
      skipped.push(result);
      continue;
    }
    seen.add(key);
    servers.push({
      ...result,
      references: n.references,
      notes: n.notes,
      scope: n.scope,
      sourcePath: n.sourcePath,
    });
  }
  return { servers, skipped };
}
