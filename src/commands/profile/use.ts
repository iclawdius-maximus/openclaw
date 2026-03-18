import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyPartialConfig } from "../../profiles/configMerge.js";
import {
  readProfile,
  resolveProfilesDir,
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
  // Build env for storage functions
  const env: NodeJS.ProcessEnv = opts.stateDir
    ? { ...process.env, OPENCLAW_STATE_DIR: opts.stateDir }
    : process.env;

  const profile = await readProfile(opts.slug, env);
  const { manifest } = profile;

  const profilesDir = resolveProfilesDir(env);
  // Profile directory path
  const profileDir = path.join(profilesDir, opts.slug);
  const profileWorkspaceDir = path.join(profileDir, "workspace");

  const filesApplied: string[] = [];
  const filesSkipped: string[] = [];
  const configKeysApplied: string[] = [];

  if (opts.sandbox) {
    // Sandbox mode: record overlay path; never touch the live workspace.
    const overlayPath = path.join(profilesDir, ".overlay");
    await fsPromises.mkdir(profilesDir, { recursive: true });
    await fsPromises.writeFile(overlayPath, profileWorkspaceDir, "utf-8");

    writeActiveProfile(opts.slug, env);
    runtime.log("Sandbox mode active — run openclaw profile exit to leave");
  } else {
    // Normal mode: copy managed files to live workspace, apply partial config.
    const liveWorkspaceDir =
      opts.workspaceDir ??
      path.join(opts.stateDir ?? path.join(os.homedir(), ".openclaw"), "workspace");

    const tiers = manifest.sync?.tiers ?? {};

    // tiers can be either:
    //  flat map: { "filename.md": "user-owned" }  (test scaffold format)
    //  grouped:  { "user-owned": ["filename.md"] } (manifest spec format)
    // Build a flat filename->tier map that handles both.
    const fileTierMap: Record<string, string> = {};
    for (const [key, value] of Object.entries(tiers)) {
      if (Array.isArray(value)) {
        // Grouped: key = tier name, value = string[]
        for (const file of value) {
          fileTierMap[file] = key;
        }
      } else if (typeof value === "string") {
        // Flat: key = filename, value = tier name
        fileTierMap[key] = value;
      }
    }

    const userOwnedFiles = new Set<string>(
      Object.entries(fileTierMap)
        .filter(([, tier]) => tier === "user-owned")
        .map(([file]) => file),
    );

    // Enumerate workspace files in the profile (missing dir = no files).
    let workspaceFiles: string[] = [];
    try {
      workspaceFiles = await fsPromises.readdir(profileWorkspaceDir);
    } catch {
      // Profile has no workspace dir — that is fine.
    }

    for (const file of workspaceFiles) {
      // user-owned files are never overwritten.
      if (userOwnedFiles.has(file)) {
        filesSkipped.push(file);
        continue;
      }

      const destPath = path.join(liveWorkspaceDir, file);

      // skip files that already exist in the live workspace.
      try {
        await fsPromises.access(destPath);
        filesSkipped.push(file);
        continue;
      } catch {
        // File absent — proceed with copy.
      }

      const srcPath = path.join(profileWorkspaceDir, file);
      await fsPromises.mkdir(path.dirname(destPath), { recursive: true });
      await fsPromises.copyFile(srcPath, destPath);
      filesApplied.push(file);
    }

    // Apply partial config overlay (openclaw.partial.json).
    const partialConfigPath = path.join(profileDir, "openclaw.partial.json");
    let partialConfig: Record<string, unknown> = {};
    try {
      const raw = await fsPromises.readFile(partialConfigPath, "utf-8");
      partialConfig = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      // No partial config — skip.
    }

    if (Object.keys(partialConfig).length > 0) {
      const result = await applyPartialConfig({
        slug: opts.slug,
        partialConfig,
        configPath: opts.configPath,
        stateDir: opts.stateDir,
      });
      configKeysApplied.push(...result.applied);
    }

    writeActiveProfile(opts.slug, env);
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
