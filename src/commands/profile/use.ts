import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyPartialConfig } from "../../profiles/configMerge.js";
import {
  readProfile,
  resolveProfilesStateDir,
  writeActiveProfile,
} from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileUseOptions = {
  slug: string;
  sandbox?: boolean;
  stateDir?: string;
  configPath?: string;
  /** Live workspace dir override for testing. Defaults to stateDir (or ~/.openclaw). */
  workspaceDir?: string;
};

export type ProfileUseResult = {
  slug: string;
  name: string;
  sandbox: boolean;
  /** Files copied to live workspace (normal mode only). */
  filesApplied: string[];
  /** Files skipped: user-owned tier or already present in live workspace. */
  filesSkipped: string[];
  configKeysApplied: string[];
};

export async function profileUseCommand(
  runtime: RuntimeEnv,
  opts: ProfileUseOptions,
): Promise<ProfileUseResult> {
  const profile = await readProfile(opts.slug, opts.stateDir);
  const { manifest } = profile;

  const profilesDir = resolveProfilesStateDir(opts.stateDir);
  const profileWorkspaceDir = path.join(profile.dir, "workspace");

  const filesApplied: string[] = [];
  const filesSkipped: string[] = [];
  let configKeysApplied: string[] = [];

  if (opts.sandbox) {
    // Sandbox mode: record overlay path; never touch the live workspace.
    const overlayPath = path.join(profilesDir, ".overlay");
    await fs.mkdir(profilesDir, { recursive: true });
    await fs.writeFile(overlayPath, profileWorkspaceDir, "utf-8");

    await writeActiveProfile(opts.slug, opts.stateDir);
    runtime.log("Sandbox mode active — run openclaw profile exit to leave");
  } else {
    // Normal mode: copy managed files to live workspace, apply partial config.
    const liveWorkspaceDir =
      opts.workspaceDir ??
      path.join(opts.stateDir ?? path.join(os.homedir(), ".openclaw"), "workspace");

    const tiers = manifest.sync?.tiers ?? {};

    // Enumerate workspace files in the profile (missing dir = no files).
    let workspaceFiles: string[] = [];
    try {
      workspaceFiles = await fs.readdir(profileWorkspaceDir);
    } catch {
      // Profile has no workspace dir — that is fine.
    }

    for (const file of workspaceFiles) {
      const tier = tiers[file] ?? "managed";

      // OD-1: user-owned files are never overwritten.
      if (tier === "user-owned") {
        filesSkipped.push(file);
        continue;
      }

      const destPath = path.join(liveWorkspaceDir, file);

      // OD-1: skip files that already exist in the live workspace.
      try {
        await fs.access(destPath);
        filesSkipped.push(file);
        continue;
      } catch {
        // File absent — proceed with copy.
      }

      const srcPath = path.join(profileWorkspaceDir, file);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.copyFile(srcPath, destPath);
      filesApplied.push(file);
    }

    // Apply partial config overlay (openclaw.partial.json).
    configKeysApplied = await applyPartialConfig({
      slug: opts.slug,
      profileDir: profile.dir,
      configPath: opts.configPath,
    });

    await writeActiveProfile(opts.slug, opts.stateDir);
    runtime.log(`Profile ${manifest.name} activated`);
  }

  return {
    slug: opts.slug,
    name: manifest.name,
    sandbox: opts.sandbox ?? false,
    filesApplied,
    filesSkipped,
    configKeysApplied,
  };
}
