import fs from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";

export type ProfileManifest = {
  name: string;
  slug: string;
  version: string;
  description?: string;
  requiredProviders?: string[];
};

export type ProfileMeta = {
  origin?: string;
  importedAt?: string;
};

export function resolveProfilesDir(stateDir: string): string {
  return path.join(stateDir, "profiles");
}

export function resolveProfileDir(stateDir: string, slug: string): string {
  return path.join(stateDir, "profiles", slug);
}

export async function writeProfile(
  slug: string,
  manifest: ProfileManifest,
  meta: ProfileMeta,
): Promise<void> {
  const stateDir = resolveStateDir();
  const profileDir = resolveProfileDir(stateDir, slug);
  await fs.mkdir(profileDir, { recursive: true });
  await fs.writeFile(
    path.join(profileDir, "profile.json"),
    JSON.stringify({ ...manifest, ...meta }, null, 2),
    "utf8",
  );
}

export async function writeSnapshot(slug: string, file: string, content: string): Promise<void> {
  const stateDir = resolveStateDir();
  const profileDir = resolveProfileDir(stateDir, slug);
  const snapshotDir = path.join(profileDir, ".snapshot");
  await fs.mkdir(snapshotDir, { recursive: true });
  await fs.writeFile(path.join(snapshotDir, file), content, "utf8");
}

export async function writeWorkspaceFile(
  slug: string,
  file: string,
  content: string,
): Promise<void> {
  const stateDir = resolveStateDir();
  const profileDir = resolveProfileDir(stateDir, slug);
  const workspaceDir = path.join(profileDir, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.writeFile(path.join(workspaceDir, file), content, "utf8");
}

export async function writeActiveProfile(slug: string): Promise<void> {
  const stateDir = resolveStateDir();
  const profilesDir = resolveProfilesDir(stateDir);
  await fs.mkdir(profilesDir, { recursive: true });
  await fs.writeFile(path.join(profilesDir, ".active"), slug, "utf8");
}
