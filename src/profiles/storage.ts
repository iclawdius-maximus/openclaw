import os from "node:os";
import path from "node:path";

export type ProfileMeta = {
  slug: string;
  name: string;
  pinned?: boolean;
  /** ISO timestamp of last successful sync */
  lastSynced?: string;
  autoSync?: {
    enabled: boolean;
    /** "daily", "weekly", "monthly", or milliseconds as string */
    interval: string;
  };
};

export type ProfileManifest = {
  version: number;
  profiles: ProfileMeta[];
};

export type Profile = {
  slug: string;
  dir: string;
  meta: ProfileMeta;
};

export type ListProfilesOpts = {
  stateDir?: string;
  configPath?: string;
};

/** Resolve the on-disk directory for a profile slug. */
export function resolveProfileDir(slug: string, stateDir?: string): string {
  const base = stateDir ?? path.join(os.homedir(), ".openclaw");
  return path.join(base, "profiles", slug);
}

/** List all installed profiles. Returns an empty array when none are found. */
export async function listProfiles(_opts?: ListProfilesOpts): Promise<Profile[]> {
  // Stub implementation — real code reads from state directory manifest.
  return [];
}
