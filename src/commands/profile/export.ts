// Stub for profileExportCommand – full implementation lives in a parallel task branch.
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileExportOptions = {
  name: string;
  version?: string;
  output?: string;
  format?: "dir" | "tar";
  includeMemory?: boolean;
  force?: boolean;
  workspaceDir?: string;
  configPath?: string;
};

export type ProfileExportResult = {
  outputPath: string;
  filesIncluded: string[];
  keysStripped: string[];
  sizeBytes: number;
  warnings: string[];
};

export async function profileExportCommand(
  _runtime: RuntimeEnv,
  _opts: ProfileExportOptions,
): Promise<ProfileExportResult> {
  throw new Error("profileExportCommand: not yet implemented");
}
