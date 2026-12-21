/**
 * A file-backed `AccessStore` for servers: the last chain answer per module,
 * in one small JSON file, so the offline rule survives a restart.
 *
 *   import { fileStore } from "paid-to-run-sdk/store";
 *   new PaidToRun({ contractId, offlinePolicy: "closed", store: fileStore("./paid-to-run.json") });
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AccessStore } from "./index.js";

export function fileStore(path: string): AccessStore {
  const load = (): Record<string, string> => {
    try {
      const v: unknown = JSON.parse(readFileSync(path, "utf8"));
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
    } catch {
      return {}; // missing or damaged file: start empty, the chain is asked anyway
    }
  };
  return {
    getItem: (key) => {
      const v = load()[key];
      return typeof v === "string" ? v : null;
    },
    setItem: (key, value) => {
      const all = load();
      all[key] = value;
      mkdirSync(dirname(path), { recursive: true });
      // Write beside the file and rename: a crash mid-write never leaves half a file.
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(all, null, 2));
      renameSync(tmp, path);
    },
  };
}
