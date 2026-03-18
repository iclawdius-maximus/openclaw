import fs from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import { resolveConfigPath, resolveStateDir } from "../config/paths.js";

export const PROFILE_CONFIG_ALLOWLIST: string[] = [
  "models",
  "agents",
  "commands",
  "hooks",
  "tools",
  "meta.lastTouchedVersion",
];

export type ApplyPartialConfigOpts = {
  slug: string;
  partialConfig: Record<string, unknown>;
  configPath?: string;
  stateDir?: string;
};

export type RevertPartialConfigOpts = {
  slug: string;
  configPath?: string;
  stateDir?: string;
};

/** Get value at a dot-notation path (e.g. "meta.lastTouchedVersion"). */
function getAtPath(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== "object" || Array.isArray(cur)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Set value at a dot-notation path (mutates, creates intermediate objects). */
function setAtPath(obj: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const existing = cur[part];
    if (existing == null || typeof existing !== "object" || Array.isArray(existing)) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

/** Delete value at a dot-notation path (mutates). Returns true if something was deleted. */
function deleteAtPath(obj: Record<string, unknown>, dotPath: string): boolean {
  const parts = dotPath.split(".");
  let cur: unknown = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (cur == null || typeof cur !== "object" || Array.isArray(cur)) {
      return false;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur == null || typeof cur !== "object" || Array.isArray(cur)) {
    return false;
  }
  const record = cur as Record<string, unknown>;
  const lastPart = parts[parts.length - 1];
  if (!Object.prototype.hasOwnProperty.call(record, lastPart)) {
    return false;
  }
  delete record[lastPart];
  return true;
}

function resolveProfileDir(slug: string, stateDir: string): string {
  return path.join(stateDir, "profiles", slug);
}

async function readRawConfig(configPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.promises.readFile(configPath, "utf-8");
    const parsed = JSON5.parse(raw);
    if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

async function writeRawConfig(configPath: string, config: Record<string, unknown>): Promise<void> {
  const dir = path.dirname(configPath);
  await fs.promises.mkdir(dir, { recursive: true });
  // Use atomic write (tmp + rename) like the main config IO
  const tmp = `${configPath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const json = JSON.stringify(config, null, 2);
  await fs.promises.writeFile(tmp, json, { encoding: "utf-8", mode: 0o600 });
  try {
    await fs.promises.rename(tmp, configPath);
  } catch {
    // Fallback for cross-device rename failures
    await fs.promises.copyFile(tmp, configPath);
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

export async function readAppliedKeys(slug: string, stateDir?: string): Promise<string[]> {
  const sd = stateDir ?? resolveStateDir();
  const filePath = path.join(resolveProfileDir(slug, sd), ".applied-keys");
  try {
    const raw = await fs.promises.readFile(filePath, "utf-8");
    return raw
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function writeAppliedKeys(
  slug: string,
  keys: string[],
  stateDir?: string,
): Promise<void> {
  const sd = stateDir ?? resolveStateDir();
  const dir = resolveProfileDir(slug, sd);
  await fs.promises.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, ".applied-keys");
  const content = keys.length > 0 ? keys.join("\n") + "\n" : "";
  await fs.promises.writeFile(filePath, content, "utf-8");
}

/**
 * Apply allowed keys from partialConfig to openclaw.json.
 * User wins: if user already has a value at a path, that path is skipped.
 * Tracks applied paths in ~/.openclaw/profiles/<slug>/.applied-keys.
 * Writes a backup to ~/.openclaw/profiles/<slug>/.openclaw.json.pre-<slug> before modifying.
 */
export async function applyPartialConfig(opts: ApplyPartialConfigOpts): Promise<{
  applied: string[];
  skipped: string[];
}> {
  const { slug, partialConfig } = opts;
  const sd = opts.stateDir ?? resolveStateDir();
  const cp = opts.configPath ?? resolveConfigPath(process.env, sd);

  const currentConfig = await readRawConfig(cp);

  // Write backup before any modification
  const pDir = resolveProfileDir(slug, sd);
  await fs.promises.mkdir(pDir, { recursive: true });
  const backupPath = path.join(pDir, `.openclaw.json.pre-${slug}`);
  await fs.promises.writeFile(backupPath, JSON.stringify(currentConfig, null, 2), "utf-8");

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const allowedPath of PROFILE_CONFIG_ALLOWLIST) {
    const partialValue = getAtPath(partialConfig, allowedPath);
    if (partialValue === undefined) {
      // Partial config doesn't provide this key — nothing to apply.
      continue;
    }

    const currentValue = getAtPath(currentConfig, allowedPath);
    if (currentValue !== undefined) {
      // User already has a value here — user wins.
      skipped.push(allowedPath);
      continue;
    }

    setAtPath(currentConfig, allowedPath, partialValue);
    applied.push(allowedPath);
  }

  if (applied.length > 0) {
    await writeRawConfig(cp, currentConfig);
    const existing = await readAppliedKeys(slug, sd);
    const merged = [...new Set([...existing, ...applied])];
    await writeAppliedKeys(slug, merged, sd);
  }

  return { applied, skipped };
}

/**
 * Revert keys previously applied by applyPartialConfig.
 * Prefers restoring the .openclaw.json.pre-<slug> backup when available;
 * otherwise removes the tracked paths one by one.
 * Returns the dot-notation paths that were reverted.
 */
export async function revertPartialConfig(opts: RevertPartialConfigOpts): Promise<string[]> {
  const { slug } = opts;
  const sd = opts.stateDir ?? resolveStateDir();
  const cp = opts.configPath ?? resolveConfigPath(process.env, sd);

  const appliedKeys = await readAppliedKeys(slug, sd);
  if (appliedKeys.length === 0) {
    return [];
  }

  const pDir = resolveProfileDir(slug, sd);
  const backupPath = path.join(pDir, `.openclaw.json.pre-${slug}`);

  try {
    const backupRaw = await fs.promises.readFile(backupPath, "utf-8");
    const backupConfig = JSON5.parse(backupRaw);
    await writeRawConfig(cp, backupConfig);
    await writeAppliedKeys(slug, [], sd);
    return appliedKeys;
  } catch {
    // No backup available — manually remove the tracked paths.
  }

  const currentConfig = await readRawConfig(cp);
  const reverted: string[] = [];
  for (const key of appliedKeys) {
    if (deleteAtPath(currentConfig, key)) {
      reverted.push(key);
    }
  }
  await writeRawConfig(cp, currentConfig);
  await writeAppliedKeys(slug, [], sd);
  return reverted;
}
