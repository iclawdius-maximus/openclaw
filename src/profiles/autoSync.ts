import { profileSyncCommand } from "../commands/profile/sync.js";
import type { RuntimeEnv } from "../runtime.js";
import { listProfiles, type Profile } from "./storage.js";

export type AutoSyncCheckResult = {
  checked: number;
  synced: string[]; // slugs that were synced
  skipped: string[]; // slugs skipped (pinned, disabled, not due)
  failed: string[]; // slugs that errored during sync
  messages: string[]; // human-readable summary lines
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Parse an interval string into milliseconds.
 * Supported: "daily", "weekly", "monthly", or a number string (ms).
 */
export function parseAutoSyncInterval(interval: string): number {
  if (interval === "daily") {
    return MS_PER_DAY;
  }
  if (interval === "weekly") {
    return 7 * MS_PER_DAY;
  }
  if (interval === "monthly") {
    return 30 * MS_PER_DAY;
  }
  const ms = Number(interval);
  if (!Number.isNaN(ms) && ms > 0) {
    return ms;
  }
  throw new Error(`Unknown autoSync interval: ${JSON.stringify(interval)}`);
}

/**
 * Check whether a profile is due for auto-sync.
 * Returns true when autoSync.enabled is set, the profile is not pinned,
 * and either the profile has never been synced or the configured interval
 * has elapsed since the last sync.
 */
export function isProfileDueForSync(profile: Profile, now?: Date): boolean {
  const { meta } = profile;
  if (!meta.autoSync?.enabled) {
    return false;
  }
  if (meta.pinned) {
    return false;
  }

  if (!meta.lastSynced) {
    return true;
  }

  const last = new Date(meta.lastSynced).getTime();
  const current = (now ?? new Date()).getTime();
  const intervalMs = parseAutoSyncInterval(meta.autoSync.interval);
  return current - last >= intervalMs;
}

/**
 * Run auto-sync for all installed profiles at startup.
 * Profiles are synced when autoSync.enabled=true, not pinned, and past the interval.
 * Errors from individual profiles are caught so one failure does not block others.
 */
export async function runAutoSyncCheck(
  runtime: RuntimeEnv,
  opts?: { stateDir?: string; now?: Date },
): Promise<AutoSyncCheckResult> {
  const env: NodeJS.ProcessEnv = opts?.stateDir
    ? { ...process.env, OPENCLAW_STATE_DIR: opts.stateDir }
    : process.env;

  const profiles = await listProfiles(env);

  const result: AutoSyncCheckResult = {
    checked: 0,
    synced: [],
    skipped: [],
    failed: [],
    messages: [],
  };

  for (const profile of profiles) {
    result.checked++;
    const slug = profile.meta.slug;

    if (!isProfileDueForSync(profile, opts?.now)) {
      result.skipped.push(slug);
      continue;
    }

    try {
      await profileSyncCommand(runtime, {
        slug,
        auto: true,
      });
      result.synced.push(slug);
    } catch (err) {
      // Log per-profile errors but continue with remaining profiles
      const msg = err instanceof Error ? err.message : String(err);
      result.messages.push(`Auto-sync failed for ${slug}: ${msg}`);
      result.failed.push(slug);
    }
  }

  const summary = formatAutoSyncMessage(result);
  if (summary) {
    result.messages.push(summary);
  }

  return result;
}

/**
 * Format a startup notification message from an AutoSyncCheckResult.
 * Returns null when nothing was synced.
 */
export function formatAutoSyncMessage(result: AutoSyncCheckResult): string | null {
  if (result.synced.length === 0) {
    return null;
  }
  const count = result.synced.length;
  const names = result.synced.join(", ");
  return `Profile sync: updated ${count} profile${count === 1 ? "" : "s"} (${names})`;
}
