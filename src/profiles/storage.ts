/**
 * Portable Profiles – storage layer (Wave 1 stub for Task 9).
 * Full implementation lives in the profiles-task1-storage branch.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export type SyncTier = "profile-owned" | "collaborative" | "user-owned";

export type ProfileManifest = {
  $schema?: string;
  name: string;
  slug: string;
  version: string;
  description?: string;
  author?: string;
  license?: string;
  openclaw?: string;
  requiredProviders?: string[];
  optionalProviders?: string[];
  requiredChannels?: string[];
  skills?: { bundled?: string[]; clawhub?: string[] };
  sync?: {
    tiers?: {
      "profile-owned"?: string[];
      collaborative?: string[];
      "user-owned"?: string[];
    };
    autoSync?: { enabled: boolean; interval: string; tier: string };
  };
  userSetup?: { files?: string[]; notes?: string };
};

export type ProfileMeta = {
  slug: string;
  origin: string;
  version: string;
  importedAt: string;
  lastSynced?: string;
  pinned?: boolean;
};

export type Profile = {
  manifest: ProfileManifest;
  meta: ProfileMeta;
};

// ─── Path helpers ─────────────────────────────────────────────────────────────

export function resolveProfilesDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveStateDir(env), "profiles");
}

export function resolveProfileDir(slug: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveProfilesDir(env), slug);
}

// ─── Sidecar helpers ──────────────────────────────────────────────────────────

async function readSidecar(profileDir: string, name: string): Promise<string | null> {
  try {
    const content = await fsPromises.readFile(path.join(profileDir, name), "utf-8");
    return content.trim() || null;
  } catch {
    return null;
  }
}

async function writeSidecar(profileDir: string, name: string, value: string): Promise<void> {
  await atomicWriteText(path.join(profileDir, name), value);
}

// ─── Atomic write ─────────────────────────────────────────────────────────────

async function atomicWriteText(dest: string, content: string): Promise<void> {
  await fsPromises.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fsPromises.writeFile(tmp, content, "utf-8");
  try {
    await fsPromises.rename(tmp, dest);
  } catch {
    await fsPromises.copyFile(tmp, dest);
    await fsPromises.unlink(tmp).catch(() => {});
  }
}

// ─── Profile CRUD ─────────────────────────────────────────────────────────────

export async function readProfile(
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Profile> {
  const profileDir = resolveProfileDir(slug, env);
  const manifestPath = path.join(profileDir, "profile.json");

  let manifestRaw: string;
  try {
    manifestRaw = await fsPromises.readFile(manifestPath, "utf-8");
  } catch {
    throw new Error(`Profile not found: ${slug} (expected ${manifestPath})`);
  }

  const manifest = JSON.parse(manifestRaw) as ProfileManifest;

  const origin = (await readSidecar(profileDir, ".origin")) ?? "";
  const version = (await readSidecar(profileDir, ".version")) ?? manifest.version ?? "";
  const importedAt = (await readSidecar(profileDir, ".imported-at")) ?? new Date(0).toISOString();
  const lastSynced = (await readSidecar(profileDir, ".last-synced")) ?? undefined;

  const meta: ProfileMeta = { slug, origin, version, importedAt };
  if (lastSynced) {
    meta.lastSynced = lastSynced;
  }

  return { manifest, meta };
}

export async function writeProfile(
  slug: string,
  manifest: ProfileManifest,
  meta: Partial<ProfileMeta>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const profileDir = resolveProfileDir(slug, env);
  await fsPromises.mkdir(profileDir, { recursive: true });

  await atomicWriteText(
    path.join(profileDir, "profile.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );

  if (meta.origin !== undefined) {
    await writeSidecar(profileDir, ".origin", meta.origin);
  }
  if (meta.version !== undefined) {
    await writeSidecar(profileDir, ".version", meta.version);
  }
  if (meta.importedAt !== undefined) {
    await writeSidecar(profileDir, ".imported-at", meta.importedAt);
  }
  if (meta.lastSynced !== undefined) {
    await writeSidecar(profileDir, ".last-synced", meta.lastSynced);
  }
}

export async function listProfiles(env: NodeJS.ProcessEnv = process.env): Promise<Profile[]> {
  const profilesDir = resolveProfilesDir(env);

  let entries: string[];
  try {
    const dirents = await fsPromises.readdir(profilesDir, { withFileTypes: true });
    entries = dirents.filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }

  const profiles: Profile[] = [];
  for (const slug of entries) {
    try {
      profiles.push(await readProfile(slug, env));
    } catch {
      // Skip corrupt/incomplete profiles.
    }
  }
  return profiles;
}

export async function removeProfile(
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const profileDir = resolveProfileDir(slug, env);
  await fsPromises.rm(profileDir, { recursive: true, force: true });
}

// ─── Active profile pointer ───────────────────────────────────────────────────

export function readActiveProfile(env: NodeJS.ProcessEnv = process.env): string | null {
  const activePath = path.join(resolveProfilesDir(env), ".active");
  try {
    const content = fs.readFileSync(activePath, "utf-8").trim();
    return content || null;
  } catch {
    return null;
  }
}

export function writeActiveProfile(
  slug: string | null,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const profilesDir = resolveProfilesDir(env);
  fs.mkdirSync(profilesDir, { recursive: true });
  const activePath = path.join(profilesDir, ".active");
  fs.writeFileSync(activePath, slug ?? "", "utf-8");
}
