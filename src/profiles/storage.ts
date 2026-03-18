import os from "node:os";
import path from "node:path";

export type ProfileManifest = {
  version?: string;
  name?: string;
  files: string[];
};

export type ProfileMeta = {
  version?: string;
  lastSynced?: string;
  origin?: string;
  pinned?: boolean;
};

export type Profile = {
  slug: string;
  manifest: ProfileManifest;
  meta: ProfileMeta;
  dir: string;
};

export function resolveProfileDir(slug: string, stateDir?: string): string {
  const base = stateDir ?? path.join(os.homedir(), ".openclaw");
  return path.join(base, "profiles", slug);
}

export async function readProfile(_slug: string): Promise<Profile | null> {
  throw new Error("Not implemented: wave 1 stub");
}

export async function writeProfile(
  _slug: string,
  _manifest: ProfileManifest,
  _meta: ProfileMeta,
): Promise<void> {
  throw new Error("Not implemented: wave 1 stub");
}

export async function readSnapshot(_slug: string, _file: string): Promise<string | null> {
  throw new Error("Not implemented: wave 1 stub");
}

export async function writeSnapshot(_slug: string, _file: string, _content: string): Promise<void> {
  throw new Error("Not implemented: wave 1 stub");
}

export async function readWorkspaceFile(_slug: string, _file: string): Promise<string | null> {
  throw new Error("Not implemented: wave 1 stub");
}

export async function writeWorkspaceFile(
  _slug: string,
  _file: string,
  _content: string,
): Promise<void> {
  throw new Error("Not implemented: wave 1 stub");
}
