import fs from "node:fs/promises";
import path from "node:path";
import { revertPartialConfig } from "../../profiles/configMerge.js";
import {
  readActiveProfile,
  resolveProfilesStateDir,
  writeActiveProfile,
} from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileExitResult = {
  /** Slug that was active before exit, or null if none. */
  wasActive: string | null;
  wasSandbox: boolean;
};

export async function profileExitCommand(
  runtime: RuntimeEnv,
  opts?: { stateDir?: string; configPath?: string },
): Promise<ProfileExitResult> {
  const slug = await readActiveProfile(opts?.stateDir);

  const profilesDir = resolveProfilesStateDir(opts?.stateDir);
  const overlayPath = path.join(profilesDir, ".overlay");

  // Determine whether the active session was in sandbox mode.
  let wasSandbox = false;
  try {
    await fs.access(overlayPath);
    wasSandbox = true;
  } catch {
    // Not sandbox mode.
  }

  if (wasSandbox) {
    await fs.unlink(overlayPath);
  } else if (slug) {
    await revertPartialConfig({ slug, configPath: opts?.configPath });
  }

  await writeActiveProfile(null, opts?.stateDir);
  runtime.log("Returned to your base configuration");

  return { wasActive: slug, wasSandbox };
}
