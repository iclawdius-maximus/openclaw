import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { minimatch } from "minimatch";

export type ScrubViolation = {
  file: string;
  line: number;
  pattern: string;
  /** Redacted snippet for display — never the full secret value. */
  snippet: string;
};

// Files that are always excluded from scanning (never scanned for secrets).
export const ALWAYS_EXCLUDED_FILES: string[] = ["MEMORY.md", "USER.md", "auth-profiles.json"];

// Glob patterns for paths that are always excluded from scanning.
export const ALWAYS_EXCLUDED_PATTERNS: string[] = [
  "identity/**",
  "credentials/**",
  "*.secret",
  "*.key",
  "*.pem",
  ".env*",
];

// Top-level config keys that are safe to include in an exported profile.
const ALLOWLISTED_TOP_LEVEL_PREFIXES = ["models", "agents", "commands", "hooks", "tools"] as const;

/**
 * Strips all secret keys from a config object, keeping only allowlisted keys.
 *
 * Allowlist: models.*, agents.*, commands.*, hooks.*, tools.*,
 *            meta.lastTouchedVersion
 * Everything else (env.*, auth.*, gateway.auth.*, channel tokens, plugin
 * tokens, etc.) is dropped.
 */
export function scrubOpenClawConfig(config: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const prefix of ALLOWLISTED_TOP_LEVEL_PREFIXES) {
    if (prefix in config) {
      result[prefix] = config[prefix];
    }
  }

  // meta.lastTouchedVersion — keep only this key from meta
  if (config["meta"] && typeof config["meta"] === "object" && !Array.isArray(config["meta"])) {
    const meta = config["meta"] as Record<string, unknown>;
    if ("lastTouchedVersion" in meta) {
      result["meta"] = { lastTouchedVersion: meta["lastTouchedVersion"] };
    }
  }

  return result;
}

// Secret-pattern definitions used by scanWorkspaceFile.
const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: "api-key-prefix",
    regex: /(sk-|xoxb-|xoxp-|xapp-|AIza|ghp_|gsk_)[A-Za-z0-9\-_]{10,}/,
  },
  {
    name: "bearer-token",
    regex: /Bearer\s+[A-Za-z0-9\-_.]{20,}/,
  },
  {
    name: "password-assignment",
    regex: /password["s]*[:=]["s]*\S{8,}/,
  },
  {
    name: "authorization-assignment",
    regex: /Authorization["s]*[:=]["s]*\S{20,}/,
  },
];

/**
 * Redact the matched secret out of the line for safe display.
 * Shows up to 4 chars of the match then replaces the rest with ***.
 */
function redactMatchForSnippet(line: string, match: RegExpMatchArray): string {
  const start = match.index ?? 0;
  const full = match[0];
  // Show at most 4 chars of the matched secret, then redact the rest.
  const visibleLen = Math.min(4, full.length);
  const redacted = full.slice(0, visibleLen) + "***";
  return line.slice(0, start) + redacted + line.slice(start + full.length);
}

/**
 * Scan a single file's content for secret patterns.
 * Returns violations with line numbers; never returns the actual secret value.
 */
export function scanWorkspaceFile(filePath: string, content: string): ScrubViolation[] {
  const violations: ScrubViolation[] = [];
  const lines = content.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { name, regex } of SECRET_PATTERNS) {
      // Use a non-global regex clone so lastIndex doesn't carry over
      const localRegex = new RegExp(regex.source, regex.flags.replace("g", ""));
      const match = localRegex.exec(line);
      if (match) {
        violations.push({
          file: filePath,
          line: i + 1,
          pattern: name,
          snippet: redactMatchForSnippet(line, match),
        });
        // One violation per pattern per line; move to next pattern.
        break;
      }
    }
  }

  return violations;
}

function isExcluded(relativePath: string): boolean {
  const basename = relativePath.split("/").pop() ?? relativePath;

  if (ALWAYS_EXCLUDED_FILES.includes(basename)) {
    return true;
  }

  for (const pattern of ALWAYS_EXCLUDED_PATTERNS) {
    if (minimatch(relativePath, pattern, { dot: true })) {
      return true;
    }
    // Also match against basename for simple patterns like *.secret
    if (minimatch(basename, pattern, { dot: true })) {
      return true;
    }
  }

  return false;
}

/**
 * Recursively collect all file paths under a directory, returning paths
 * relative to the bundle root.
 */
async function collectFiles(dir: string, base: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const nested = await collectFiles(join(dir, entry.name), rel);
      files.push(...nested);
    } else {
      files.push(rel);
    }
  }
  return files;
}

/**
 * Scan all files in a profile bundle directory for secret patterns.
 *
 * Automatically skips: MEMORY.md, USER.md, identity/, credentials/,
 * auth-profiles.json, *.secret, *.key, *.pem, .env*
 */
export async function scanProfileBundle(dir: string): Promise<ScrubViolation[]> {
  const allFiles = await collectFiles(dir, "");
  const violations: ScrubViolation[] = [];

  for (const rel of allFiles) {
    if (isExcluded(rel)) {
      continue;
    }

    const fullPath = join(dir, rel);
    let content: string;
    try {
      content = await readFile(fullPath, "utf8");
    } catch {
      // Skip unreadable files (binary, permission errors, etc.)
      continue;
    }

    const fileViolations = scanWorkspaceFile(rel, content);
    violations.push(...fileViolations);
  }

  return violations;
}
