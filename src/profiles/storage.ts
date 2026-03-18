/**
 * Wave 1 stub — portable profiles storage layer.
 * Real implementation lives in the profiles Wave 1 task; this stub satisfies
 * the imports needed by Task 8 use/exit commands and their tests.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type SyncTier = "managed" | "user-owned" | "optional";

export type ProfileManifest = {
  version: string;
  slug: string;
  name: string;
  sync?: {
    /** Map of filename -> tier */
    tiers?: Record<string, SyncTier>;
  };
};

export type Profile = {
  manifest: ProfileManifest;
  dir: string;
};

export function resolveProfilesStateDir(stateDir?: string): string {
  return path.join(stateDir ?? path.join(os.homedir(), ".openclaw"), "profiles");
}

export function resolveProfileDir(slug: string, stateDir?: string): string {
  return path.join(resolveProfilesStateDir(stateDir), slug);
}

export async function readProfile(slug: string, stateDir?: string): Promise<Profile> {
  const dir = resolveProfileDir(slug, stateDir);
  const manifestPath = path.join(dir, "profile.json");
  const raw = await fs.readFile(manifestPath, "utf-8");
  const manifest = JSON.parse(raw) as ProfileManifest;
  return { manifest, dir };
}

export async function readActiveProfile(stateDir?: string): Promise<string | null> {
  const activePath = path.join(resolveProfilesStateDir(stateDir), ".active");
  try {
    const text = (await fs.readFile(activePath, "utf-8")).trim();
    return text || null;
  } catch {
    return null;
  }
}

export async function writeActiveProfile(slug: string | null, stateDir?: string): Promise<void> {
  const activePath = path.join(resolveProfilesStateDir(stateDir), ".active");
  if (slug === null) {
    try {
      await fs.unlink(activePath);
    } catch {
      // ignore — already absent
    }
  } else {
    await fs.mkdir(path.dirname(activePath), { recursive: true });
    await fs.writeFile(activePath, slug, "utf-8");
  }
}

export async function readWorkspaceFile(
  slug: string,
  file: string,
  stateDir?: string,
): Promise<string> {
  const dir = resolveProfileDir(slug, stateDir);
  return fs.readFile(path.join(dir, "workspace", file), "utf-8");
}

export async function writeWorkspaceFile(
  slug: string,
  file: string,
  content: string,
  stateDir?: string,
): Promise<void> {
  const dir = resolveProfileDir(slug, stateDir);
  const filePath = path.join(dir, "workspace", file);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf-8");
}
