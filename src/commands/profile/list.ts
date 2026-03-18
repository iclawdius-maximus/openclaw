import fs from "node:fs";
import path from "node:path";
import { listProfiles, readActiveProfile, resolveProfileDir } from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";
import { isRich, theme } from "../../terminal/theme.js";

export type ProfileListOptions = {
  json?: boolean;
  stateDir?: string;
};

export type ProfileListResult = {
  profiles: Array<{
    slug: string;
    name: string;
    version: string;
    origin: string;
    lastSynced: string | null;
    active: boolean;
    pinned: boolean;
  }>;
};

export async function profileListCommand(
  runtime: RuntimeEnv,
  opts?: ProfileListOptions,
): Promise<ProfileListResult> {
  const env: NodeJS.ProcessEnv = opts?.stateDir
    ? { ...process.env, OPENCLAW_STATE_DIR: opts.stateDir }
    : process.env;

  const profiles = await listProfiles(env);
  const activeSlug = readActiveProfile(env);

  const result: ProfileListResult = {
    profiles: await Promise.all(
      profiles.map(async (p) => {
        const profileDir = resolveProfileDir(p.meta.slug, env);
        const pinned = fs.existsSync(path.join(profileDir, ".pinned"));
        return {
          slug: p.meta.slug,
          name: p.manifest.name,
          version: p.meta.version,
          origin: p.meta.origin,
          lastSynced: p.meta.lastSynced ?? null,
          active: p.meta.slug === activeSlug,
          pinned,
        };
      }),
    ),
  };

  if (opts?.json) {
    runtime.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.profiles.length === 0) {
    runtime.log("No profiles installed. Run: openclaw profile import <source>");
    return result;
  }

  const rich = isRich();

  const SLUG_PAD = 16;
  const NAME_PAD = 22;
  const VERSION_PAD = 9;
  const ORIGIN_PAD = 22;

  const header = [
    "SLUG".padEnd(SLUG_PAD),
    "   ",
    "NAME".padEnd(NAME_PAD),
    "VERSION".padEnd(VERSION_PAD),
    "ORIGIN".padEnd(ORIGIN_PAD),
    "LAST SYNCED",
  ].join("");

  runtime.log(rich ? theme.muted(header) : header);

  for (const p of result.profiles) {
    const marker = p.active ? " * " : "   ";
    const slug = p.slug.padEnd(SLUG_PAD);
    const name = p.name.padEnd(NAME_PAD);
    const version = p.version.padEnd(VERSION_PAD);
    const origin = p.origin.padEnd(ORIGIN_PAD);
    const lastSynced = p.lastSynced ? p.lastSynced.slice(0, 10) : "-";

    const line = `${slug}${marker}${name}${version}${origin}${lastSynced}`;
    runtime.log(rich && p.active ? theme.accent(line) : line);
  }

  if (result.profiles.some((p) => p.active)) {
    runtime.log("(* = active)");
  }

  return result;
}
