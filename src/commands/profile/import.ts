// Stub for profileImportCommand – full implementation lives in a parallel task branch.
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileImportOptions = {
  source: string;
  slug?: string;
  overwrite?: boolean;
  noActivate?: boolean;
  sandbox?: boolean;
  stateDir?: string;
  configPath?: string;
};

export type ProfileImportResult = {
  slug: string;
  name: string;
  filesWritten: string[];
  configKeysApplied: string[];
  configKeysSkipped: string[];
  requiredProvidersMissing: string[];
  setupChecklist: string[];
};

export async function profileImportCommand(
  _runtime: RuntimeEnv,
  _opts: ProfileImportOptions,
): Promise<ProfileImportResult> {
  throw new Error("profileImportCommand: not yet implemented");
}
