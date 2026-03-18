import fsPromises from "node:fs/promises";
import path from "node:path";
import { revertPartialConfig } from "../../profiles/configMerge.js";
import {
  listProfiles,
  readActiveProfile,
  removeProfile,
  resolveProfileDir,
  writeActiveProfile,
} from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileRemoveOptions = {
  slug: string;
  keepWorkspace?: boolean;
  stateDir?: string;
  configPath?: string;
  workspaceDir?: string;
};

export type ProfileRemoveResult = {
  slug: string;
  configKeysReverted: string[];
  filesRemoved: string[];
};

/** Recursively collect all file paths under a directory. */
async function collectFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  try {
    const entries = await fsPromises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await collectFiles(fullPath)));
      } else {
        files.push(fullPath);
      }
    }
  } catch {
    // Directory does not exist — treat as empty.
  }
  return files;
}

export async function profileRemoveCommand(
  runtime: RuntimeEnv,
  opts: ProfileRemoveOptions,
): Promise<ProfileRemoveResult> {
  const { slug, keepWorkspace, stateDir, configPath } = opts;

  const env: NodeJS.ProcessEnv = stateDir
    ? { ...process.env, OPENCLAW_STATE_DIR: stateDir }
    : process.env;

  // Read profile — throw if not found.
  const profiles = await listProfiles(env);
  const profile = profiles.find((p) => p.meta.slug === slug);
  if (!profile) {
    throw new Error(`Profile not found: ${slug}`);
  }

  const profileDir = resolveProfileDir(slug, env);

  // Revert any config keys applied by this profile.
  const configKeysReverted = await revertPartialConfig({ slug, stateDir, configPath });

  // If this is the active profile, clear .active.
  const activeSlug = readActiveProfile(env);
  if (activeSlug === slug) {
    writeActiveProfile(null, env);
  }

  // Collect workspace files and/or preserve workspace based on keepWorkspace flag.
  let filesRemoved: string[] = [];
  const workspaceDir = path.join(profileDir, "workspace");

  if (!keepWorkspace) {
    // Collect workspace files before deleting everything.
    filesRemoved = await collectFiles(workspaceDir);
    await removeProfile(slug, env);
  } else {
    // Delete all profile metadata/config — preserve workspace subdir.
    try {
      const entries = await fsPromises.readdir(profileDir, { withFileTypes: true });
      await Promise.all(
        entries
          .filter((e) => e.name !== "workspace")
          .map((e) =>
            fsPromises.rm(path.join(profileDir, e.name), { recursive: true, force: true }),
          ),
      );
    } catch {
      // Profile dir may have already been removed.
    }
    // filesRemoved stays empty — workspace was kept.
  }

  runtime.log(`Profile ${profile.manifest.name} removed`);

  return { slug, configKeysReverted, filesRemoved };
}
