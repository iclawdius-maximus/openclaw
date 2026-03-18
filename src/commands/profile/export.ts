/**
 * profile export command
 *
 * Packages a portable OpenClaw profile bundle (.ocprofile) from the local
 * workspace and config, scrubbing secrets in the process.
 *
 * Wave 1 dependency interfaces (src/profiles/scrub.ts + src/profiles/storage.ts)
 * are declared locally here so this module compiles independently. The
 * integration wiring step must replace these stubs with real imports once Wave 1
 * lands.
 */

import fs from "node:fs";
import path from "node:path";
import { resolveConfigPath, resolveStateDir } from "../../config/paths.js";
import type { RuntimeEnv } from "../../runtime.js";

// ---------------------------------------------------------------------------
// Wave 1 stub interfaces — replace with real imports at integration time
// ---------------------------------------------------------------------------

/** @integration-stub replace with: import { scrubOpenClawConfig } from "../../profiles/scrub.js" */
export type ScrubViolation = {
  file: string;
  line: number;
  pattern: string;
  match: string;
};

/** @integration-stub */
export type ScrubDeps = {
  scrubOpenClawConfig(config: Record<string, unknown>): Record<string, unknown>;
  scanWorkspaceFile(filePath: string, content: string): ScrubViolation[];
  scanProfileBundle(dir: string): Promise<ScrubViolation[]>;
  ALWAYS_EXCLUDED_FILES: string[];
  ALWAYS_EXCLUDED_PATTERNS: string[];
};

/** @integration-stub replace with: import { resolveProfilesDir } from "../../profiles/storage.js" */
export type ProfileManifest = {
  name: string;
  slug: string;
  version: string;
  openclaw: string;
  author: string;
};

// Default scrub implementations used when no deps are injected.
// These are intentionally minimal; Wave 1 provides real logic.
const defaultScrubDeps: ScrubDeps = {
  scrubOpenClawConfig(config) {
    const STRIP_KEYS = new Set([
      "auth",
      "credentials",
      "env",
      "gateway",
      "token",
      "secret",
      "password",
      "apiKey",
      "api_key",
    ]);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(config)) {
      if (!STRIP_KEYS.has(k)) {
        out[k] = v;
      }
    }
    return out;
  },
  scanWorkspaceFile(_filePath, content) {
    // Very basic check — Wave 1 provides full pattern set
    const violations: ScrubViolation[] = [];
    const SECRET_RE = /(?:password|secret|api[_-]?key|token|private[_-]?key)\s*[:=]\s*\S+/gi;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i]?.match(SECRET_RE);
      if (m) {
        for (const match of m) {
          violations.push({ file: _filePath, line: i + 1, pattern: "secret", match });
        }
      }
    }
    return violations;
  },
  async scanProfileBundle(dir) {
    const violations: ScrubViolation[] = [];
    const walk = (d: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const rel = path.relative(dir, full);
          const content = fs.readFileSync(full, "utf8");
          violations.push(...defaultScrubDeps.scanWorkspaceFile(rel, content));
        }
      }
    };
    if (fs.existsSync(dir)) {
      walk(dir);
    }
    return violations;
  },
  ALWAYS_EXCLUDED_FILES: ["MEMORY.md", "USER.md", "auth-profiles.json"],
  ALWAYS_EXCLUDED_PATTERNS: [
    "identity/**",
    "credentials/**",
    "*.secret",
    "*.key",
    "*.pem",
    ".env*",
  ],
};

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type ProfileExportOptions = {
  /** required: "author/profile-name" */
  name: string;
  /** default "1.0.0" */
  version?: string;
  /** output path, default ./<slug>.ocprofile */
  output?: string;
  /** default "dir" */
  format?: "dir" | "tar";
  /** include MEMORY.md (shows warning, requires confirm) */
  includeMemory?: boolean;
  /** override secret scan warnings */
  force?: boolean;
  /** override for testing */
  workspaceDir?: string;
  /** override for testing */
  configPath?: string;
};

export type ProfileExportResult = {
  outputPath: string;
  filesIncluded: string[];
  keysStripped: string[];
  sizeBytes: number;
  warnings: string[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Derive a filesystem-safe slug from a profile name. */
function slugify(name: string): string {
  return name.replace(/[/\s]+/g, "-").toLowerCase();
}

/** Check whether a relative path matches any glob-like pattern from ALWAYS_EXCLUDED_PATTERNS. */
function matchesExcludedPattern(rel: string, patterns: string[]): boolean {
  for (const pattern of patterns) {
    if (pattern.endsWith("/**")) {
      const prefix = pattern.slice(0, -3);
      if (rel === prefix || rel.startsWith(prefix + "/") || rel.startsWith(prefix + "\\")) {
        return true;
      }
    } else if (pattern.startsWith("*.")) {
      const ext = pattern.slice(1); // e.g. ".secret"
      if (rel.endsWith(ext)) {
        return true;
      }
    } else if (pattern.startsWith(".env")) {
      const base = path.basename(rel);
      if (base.startsWith(".env")) {
        return true;
      }
    } else {
      if (rel === pattern) {
        return true;
      }
    }
  }
  return false;
}

/** Recursively collect files under dir, returning relative paths. */
function collectFiles(dir: string): string[] {
  const results: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(dir, full));
      }
    }
  };
  if (fs.existsSync(dir)) {
    walk(dir);
  }
  return results;
}

/** Compute total size of a directory tree. */
function dirSizeBytes(dir: string): number {
  let total = 0;
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        total += fs.statSync(full).size;
      }
    }
  };
  if (fs.existsSync(dir)) {
    walk(dir);
  }
  return total;
}

// ---------------------------------------------------------------------------
// Main command
// ---------------------------------------------------------------------------

export async function profileExportCommand(
  runtime: RuntimeEnv,
  opts: ProfileExportOptions,
  /** Injected for testing; uses defaults when omitted. */
  scrubDeps: ScrubDeps = defaultScrubDeps,
): Promise<ProfileExportResult> {
  const warnings: string[] = [];

  // 1. Resolve workspace dir
  const stateDir = resolveStateDir();
  const workspaceDir = opts.workspaceDir ?? path.join(stateDir, "workspace");

  // 2. Read openclaw.json
  const configPath = opts.configPath ?? resolveConfigPath();
  let rawConfig: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      rawConfig = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    } catch {
      // Non-fatal; export proceeds with empty config
      warnings.push(`Could not parse config at ${configPath}; exporting empty config`);
    }
  }

  // 3. Scrub config
  const scrubbedConfig = scrubDeps.scrubOpenClawConfig(rawConfig);

  // 4. Collect stripped keys
  const allKeys = Object.keys(rawConfig);
  const keptKeys = new Set(Object.keys(scrubbedConfig));
  const keysStripped = allKeys.filter((k) => !keptKeys.has(k));

  // 5. Scan workspace files for secrets
  const workspaceFiles = collectFiles(workspaceDir);
  const allViolations: ScrubViolation[] = [];
  for (const rel of workspaceFiles) {
    const full = path.join(workspaceDir, rel);
    const content = fs.readFileSync(full, "utf8");
    const v = scrubDeps.scanWorkspaceFile(rel, content);
    allViolations.push(...v);
  }

  if (allViolations.length > 0) {
    const offenders = [...new Set(allViolations.map((v) => v.file))];
    if (!opts.force) {
      throw new Error(
        `Secret scan found violations in ${offenders.length} file(s):\n` +
          offenders.map((f) => `  • ${f}`).join("\n") +
          "\nUse --force to export anyway.",
      );
    }
    warnings.push(
      `Secret scan found violations in ${offenders.length} file(s) (exported with --force): ` +
        offenders.join(", "),
    );
  }

  // 6. Determine included workspace files
  const excludedFileSet = new Set(scrubDeps.ALWAYS_EXCLUDED_FILES.map((f) => f.toLowerCase()));
  const includedRelPaths: string[] = [];

  for (const rel of workspaceFiles) {
    const basename = path.basename(rel).toLowerCase();
    if (excludedFileSet.has(basename)) {
      // Special case: MEMORY.md may be included when requested
      if (basename === "memory.md" && opts.includeMemory) {
        runtime.error(
          "WARNING: MEMORY.md contains personal/conversational data. " +
            "Review before sharing this profile.",
        );
        warnings.push("MEMORY.md included; contains personal/conversational data.");
        includedRelPaths.push(rel);
      }
      // All other always-excluded files are silently skipped
      continue;
    }
    if (matchesExcludedPattern(rel, scrubDeps.ALWAYS_EXCLUDED_PATTERNS)) {
      continue;
    }
    includedRelPaths.push(rel);
  }

  // 7. Derive slug
  const slug = slugify(opts.name);
  const version = opts.version ?? "1.0.0";
  const format = opts.format ?? "dir";

  // 8. Build output path
  const outputDir = opts.output ?? path.join(process.cwd(), `${slug}.ocprofile`);
  const finalOutputPath = format === "tar" ? `${outputDir}.tar.gz` : outputDir;

  // Ensure output dir is clean
  if (fs.existsSync(outputDir)) {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outputDir, { recursive: true });

  // 9. Write profile.json manifest
  const authorPrefix = opts.name.includes("/") ? opts.name.split("/")[0] : opts.name;
  const manifest: ProfileManifest = {
    name: opts.name,
    slug,
    version,
    openclaw: ">=2026.3.8",
    author: authorPrefix,
  };
  fs.writeFileSync(path.join(outputDir, "profile.json"), JSON.stringify(manifest, null, 2));

  // 10. Write openclaw.partial.json
  fs.writeFileSync(
    path.join(outputDir, "openclaw.partial.json"),
    JSON.stringify(scrubbedConfig, null, 2),
  );

  // 11. Copy allowed workspace files
  const filesIncluded: string[] = ["profile.json", "openclaw.partial.json"];
  for (const rel of includedRelPaths) {
    const src = path.join(workspaceDir, rel);
    const dest = path.join(outputDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    filesIncluded.push(rel);
  }

  // 12. Compress to tar.gz if requested
  if (format === "tar") {
    const { execSync } = await import("node:child_process");
    const tarTarget = path.basename(outputDir);
    const parentDir = path.dirname(outputDir);
    execSync(`tar -czf "${finalOutputPath}" -C "${parentDir}" "${tarTarget}"`);
    fs.rmSync(outputDir, { recursive: true, force: true });
    const sizeBytes = fs.statSync(finalOutputPath).size;
    return { outputPath: finalOutputPath, filesIncluded, keysStripped, sizeBytes, warnings };
  }

  // 13. Return result
  const sizeBytes = dirSizeBytes(outputDir);
  return { outputPath: outputDir, filesIncluded, keysStripped, sizeBytes, warnings };
}
