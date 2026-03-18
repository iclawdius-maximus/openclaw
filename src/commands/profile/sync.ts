import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyPartialConfig } from "../../profiles/configMerge.js";
import { mergeBundle, type MergeReport } from "../../profiles/merge.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileSyncOptions = {
  slug?: string; // if omitted + no --all, sync active profile
  all?: boolean; // sync all installed profiles
  dryRun?: boolean;
  file?: string; // sync single file only
  pin?: boolean; // write .pinned file, block future auto-syncs
  toVersion?: string; // sync to specific version
  auto?: boolean; // non-interactive: auto-apply eager tier, skip conflicts
  stateDir?: string;
  configPath?: string;
};

export type ProfileSyncResult = {
  slug: string;
  autoApplied: number;
  skipped: number;
  conflicts: number;
  deleted: number;
  dryRun: boolean;
  pendingConflicts: string[]; // file names with unresolved conflicts
};

export class NotImplementedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotImplementedError";
  }
}

function resolveProfilesBase(stateDir?: string): string {
  const base = stateDir ?? path.join(os.homedir(), ".openclaw");
  return path.join(base, "profiles");
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function listInstalledSlugs(base: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(base, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function readActiveSlug(base: string): Promise<string | null> {
  try {
    const content = await fs.readFile(path.join(base, ".active"), "utf8");
    return content.trim() || null;
  } catch {
    return null;
  }
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function fetchBundle(origin: string, tempDir: string): Promise<void> {
  if (origin.startsWith("clawhub:")) {
    throw new NotImplementedError("clawhub origins are not yet supported");
  }
  if (origin.startsWith("file:")) {
    const srcPath = origin.slice("file:".length);
    await copyDir(srcPath, tempDir);
    return;
  }
  if (origin.startsWith("http://") || origin.startsWith("https://")) {
    // Full HTTP fetch + zip extraction is future work
    throw new NotImplementedError("HTTP origins are not yet implemented");
  }
  throw new Error(`Unknown origin scheme: ${origin}`);
}

async function syncOneProfile(
  runtime: RuntimeEnv,
  profileDir: string,
  slug: string,
  opts: ProfileSyncOptions,
): Promise<ProfileSyncResult> {
  const result: ProfileSyncResult = {
    slug,
    autoApplied: 0,
    skipped: 0,
    conflicts: 0,
    deleted: 0,
    dryRun: opts.dryRun ?? false,
    pendingConflicts: [],
  };

  // Read .origin
  const originPath = path.join(profileDir, ".origin");
  let origin: string;
  try {
    origin = (await fs.readFile(originPath, "utf8")).trim();
  } catch {
    runtime.log(`[profile sync] ${slug}: no .origin file, skipping`);
    return result;
  }

  // Check .pinned — skip if the profile is pinned
  const pinnedPath = path.join(profileDir, ".pinned");
  if (await fileExists(pinnedPath)) {
    runtime.log(`[profile sync] ${slug}: profile is pinned, skipping`);
    return { ...result, skipped: 1 };
  }

  // --pin: write the pinned marker and return without syncing
  if (opts.pin) {
    if (!opts.dryRun) {
      await fs.writeFile(pinnedPath, new Date().toISOString(), "utf8");
    }
    runtime.log(`[profile sync] ${slug}: pinned`);
    return result;
  }

  const snapshotDir = path.join(profileDir, ".snapshot");
  const preSyncDir = path.join(profileDir, ".snapshot.pre-sync");

  // Fetch bundle to a temp dir first, before touching any local state
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `openclaw-profile-sync-${slug}-`));

  try {
    await fetchBundle(origin, tempDir);

    // Pre-sync: copy .snapshot/ to .snapshot.pre-sync/ as a rollback point
    if (!opts.dryRun) {
      await fs.rm(preSyncDir, { recursive: true, force: true });
      if (await fileExists(snapshotDir)) {
        await copyDir(snapshotDir, preSyncDir);
      }
    }

    // Merge the fetched bundle against the current snapshot and workspace
    const mergeReport: MergeReport = await mergeBundle({
      slug,
      snapshotDir,
      theirsDir: tempDir,
      yoursDir: profileDir,
      dryRun: opts.dryRun,
    });

    // Tally merge results from the structured MergeReport
    result.autoApplied = mergeReport.autoApplied.length;
    result.skipped = mergeReport.skipped.length;
    result.deleted = mergeReport.deleted.length;
    result.conflicts = mergeReport.conflicts.length;
    result.pendingConflicts = mergeReport.conflicts.map((f) => f.file);

    if (mergeReport.conflicts.length > 0 && opts.auto) {
      for (const conflict of mergeReport.conflicts) {
        runtime.log(
          `[profile sync] ${slug}: conflict on ${conflict.file}, skipping (--auto mode)`,
        );
      }
    } else {
      for (const conflict of mergeReport.conflicts) {
        runtime.log(`[profile sync] ${slug}: conflict on ${conflict.file}`);
      }
    }

    // Write auto-applied files to workspace and snapshot
    if (!opts.dryRun) {
      for (const fileMerge of mergeReport.autoApplied) {
        if (fileMerge.result !== undefined) {
          // Write to workspace
          const workspacePath = path.join(profileDir, fileMerge.file);
          await fs.mkdir(path.dirname(workspacePath), { recursive: true });
          await fs.writeFile(workspacePath, fileMerge.result, "utf8");
          // Update snapshot to match
          const snapshotFilePath = path.join(snapshotDir, fileMerge.file);
          await fs.mkdir(path.dirname(snapshotFilePath), { recursive: true });
          await fs.writeFile(snapshotFilePath, fileMerge.result, "utf8");
        }
      }
    }

    // Merge openclaw.partial.json if the bundle contains one
    const partialConfigPath = path.join(tempDir, "openclaw.partial.json");
    if (await fileExists(partialConfigPath)) {
      if (!opts.dryRun) {
        let partialConfig: Record<string, unknown> = {};
        try {
          const raw = await fs.readFile(partialConfigPath, "utf8");
          partialConfig = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // Skip unreadable partial config
        }
        if (Object.keys(partialConfig).length > 0) {
          await applyPartialConfig({
            slug,
            partialConfig,
            configPath:
              opts.configPath ??
              path.join(opts.stateDir ?? path.join(os.homedir(), ".openclaw"), "openclaw.json"),
            stateDir: opts.stateDir,
          });
        }
      }
    }

    // Update .version and .last-synced metadata
    if (!opts.dryRun) {
      const bundleVersionPath = path.join(tempDir, ".version");
      if (await fileExists(bundleVersionPath)) {
        const version = (await fs.readFile(bundleVersionPath, "utf8")).trim();
        await fs.writeFile(path.join(profileDir, ".version"), version, "utf8");
      }
      await fs.writeFile(path.join(profileDir, ".last-synced"), new Date().toISOString(), "utf8");
    }

    return result;
  } catch (err) {
    // Rollback: restore .snapshot/ from .snapshot.pre-sync/ if it was backed up
    if (!opts.dryRun && (await fileExists(preSyncDir))) {
      await fs.rm(snapshotDir, { recursive: true, force: true });
      await copyDir(preSyncDir, snapshotDir);
    }
    throw err;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

export async function profileSyncCommand(
  runtime: RuntimeEnv,
  opts: ProfileSyncOptions,
): Promise<ProfileSyncResult[]> {
  const base = resolveProfilesBase(opts.stateDir);

  let slugs: string[];
  if (opts.all) {
    slugs = await listInstalledSlugs(base);
  } else if (opts.slug) {
    slugs = [opts.slug];
  } else {
    const active = await readActiveSlug(base);
    if (!active) {
      runtime.log("[profile sync] No active profile and no --slug or --all specified");
      return [];
    }
    slugs = [active];
  }

  const results: ProfileSyncResult[] = [];
  for (const slug of slugs) {
    const profileDir = path.join(base, slug);
    try {
      const result = await syncOneProfile(runtime, profileDir, slug, opts);
      results.push(result);
    } catch (err) {
      runtime.error(`[profile sync] ${slug}: error: ${String(err)}`);
      throw err;
    }
  }
  return results;
}
