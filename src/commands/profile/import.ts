import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { resolveConfigPath, resolveStateDir } from "../../config/paths.js";
import { applyPartialConfig } from "../../profiles/configMerge.js";
import { scanProfileBundle } from "../../profiles/scrub.js";
import {
  resolveProfileDir,
  resolveProfilesDir,
  type ProfileManifest,
} from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ProfileImportOptions = {
  source: string; // local path, URL, or clawhub:<name>[@version]
  slug?: string; // override slug
  overwrite?: boolean;
  noActivate?: boolean;
  sandbox?: boolean;
  stateDir?: string; // override for testing
  configPath?: string; // override for testing
};

export type ProfileImportResult = {
  slug: string;
  name: string;
  filesWritten: string[];
  configKeysApplied: string[];
  configKeysSkipped: string[];
  requiredProvidersMissing: string[];
  setupChecklist: string[];
};

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Recursively copy all files from src to dest, collecting relative paths in written[]. */
async function copyDir(src: string, dest: string, written: string[], relBase = ""): Promise<void> {
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const relPath = relBase ? path.join(relBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      await fs.mkdir(destPath, { recursive: true });
      await copyDir(srcPath, destPath, written, relPath);
    } else {
      await fs.copyFile(srcPath, destPath);
      written.push(relPath);
    }
  }
}

/**
 * After extracting a .tar.gz, locate the directory that contains profile.json.
 * Handles both root-level and single-subdirectory layouts.
 */
async function findBundleRoot(extractDir: string): Promise<string> {
  if (await fileExists(path.join(extractDir, "profile.json"))) {
    return extractDir;
  }
  const entries = await fs.readdir(extractDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const candidate = path.join(extractDir, entry.name);
      if (await fileExists(path.join(candidate, "profile.json"))) {
        return candidate;
      }
    }
  }
  throw new Error(
    `profile.json not found in bundle root or any immediate subdirectory of: ${extractDir}`,
  );
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export async function profileImportCommand(
  _runtime: RuntimeEnv,
  opts: ProfileImportOptions,
): Promise<ProfileImportResult> {
  // Temp dirs to clean up on exit
  const tempDirs: string[] = [];

  try {
    // 1. Resolve source to a local directory
    let sourceDir: string;

    if (opts.source.startsWith("clawhub:")) {
      throw new Error("ClawHub import not yet implemented");
    } else if (/^https?:\/\//.test(opts.source)) {
      const fetchTmp = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-profile-fetch-"));
      tempDirs.push(fetchTmp);

      const response = await fetch(opts.source);
      if (!response.ok) {
        throw new Error(`Failed to fetch profile: ${response.status} ${response.statusText}`);
      }
      const buffer = await response.arrayBuffer();
      const archivePath = path.join(fetchTmp, "profile.tar.gz");
      await fs.writeFile(archivePath, Buffer.from(buffer));

      const extractDir = path.join(fetchTmp, "extracted");
      await fs.mkdir(extractDir, { recursive: true });
      await tar.x({ file: archivePath, cwd: extractDir, gzip: true });
      sourceDir = await findBundleRoot(extractDir);
    } else if (opts.source.endsWith(".tar.gz")) {
      const extractTmp = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-profile-extract-"));
      tempDirs.push(extractTmp);
      await tar.x({ file: opts.source, cwd: extractTmp, gzip: true });
      sourceDir = await findBundleRoot(extractTmp);
    } else {
      sourceDir = opts.source;
    }

    // 2. Validate profile.json
    const profileJsonPath = path.join(sourceDir, "profile.json");
    let manifest: ProfileManifest;
    try {
      const raw = await fs.readFile(profileJsonPath, "utf8");
      manifest = JSON.parse(raw) as ProfileManifest;
    } catch {
      throw new Error(`profile.json not found or invalid in source: ${opts.source}`);
    }

    if (!manifest.name || !manifest.slug || !manifest.version) {
      throw new Error("profile.json missing required fields: name, slug, version");
    }

    // 3. Security scan
    const violations = await scanProfileBundle(sourceDir);
    if (violations.length > 0) {
      const details = violations.map((v) => `  ${v.file}: pattern=${v.pattern}`).join("\n");
      throw new Error(`Profile bundle contains security violations:\n${details}`);
    }

    // 4. Derive slug
    const slug = opts.slug ?? manifest.slug ?? slugify(manifest.name);

    // 5. Check for existing profile
    const stateDir = opts.stateDir ?? resolveStateDir();
    const env: NodeJS.ProcessEnv = { OPENCLAW_STATE_DIR: stateDir };
    const profilesDir = resolveProfilesDir(env);
    const finalProfileDir = resolveProfileDir(slug, env);

    if (await fileExists(finalProfileDir)) {
      if (!opts.overwrite) {
        throw new Error(`Profile '${slug}' already exists. Use --overwrite to replace it.`);
      }
    }

    // 6. Create staging dir and copy all source files
    const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-profile-staging-"));
    tempDirs.push(stagingDir);

    const filesWritten: string[] = [];
    await copyDir(sourceDir, stagingDir, filesWritten);

    // 7. Write .snapshot/ as a copy of workspace/ at import time
    const workspaceDir = path.join(stagingDir, "workspace");
    const snapshotDir = path.join(stagingDir, ".snapshot");
    if (await fileExists(workspaceDir)) {
      await fs.mkdir(snapshotDir, { recursive: true });
      await copyDir(workspaceDir, snapshotDir, []);
    }

    // 8. Write metadata files
    const now = new Date().toISOString();
    await fs.writeFile(path.join(stagingDir, ".origin"), opts.source, "utf8");
    await fs.writeFile(path.join(stagingDir, ".version"), manifest.version, "utf8");
    await fs.writeFile(path.join(stagingDir, ".imported-at"), now, "utf8");
    filesWritten.push(".origin", ".version", ".imported-at");

    // 9. Scaffold USER.md stub if not present
    const userMdStaging = path.join(stagingDir, "USER.md");
    const userMdScaffolded = !(await fileExists(userMdStaging));
    if (userMdScaffolded) {
      await fs.writeFile(userMdStaging, "# USER.md\nFill in your personal context here.\n", "utf8");
      filesWritten.push("USER.md");
    }

    // 10. Scaffold MEMORY.md stub if not present
    const memoryMdStaging = path.join(stagingDir, "MEMORY.md");
    const memoryMdScaffolded = !(await fileExists(memoryMdStaging));
    if (memoryMdScaffolded) {
      await fs.writeFile(
        memoryMdStaging,
        "# MEMORY.md - Credentials Only\nAdd your credentials here.\n",
        "utf8",
      );
      filesWritten.push("MEMORY.md");
    }

    // 11. Move staging dir to final location (remove staging from cleanup list first)
    tempDirs.splice(tempDirs.indexOf(stagingDir), 1);
    await fs.mkdir(profilesDir, { recursive: true });
    if (opts.overwrite && (await fileExists(finalProfileDir))) {
      await fs.rm(finalProfileDir, { recursive: true, force: true });
    }
    try {
      await fs.rename(stagingDir, finalProfileDir);
    } catch (err) {
      // Cross-device rename (EXDEV): fall back to copy + delete
      if ((err as NodeJS.ErrnoException).code === "EXDEV") {
        await fs.mkdir(finalProfileDir, { recursive: true });
        await copyDir(stagingDir, finalProfileDir, []);
        await fs.rm(stagingDir, { recursive: true, force: true });
      } else {
        tempDirs.push(stagingDir); // restore to cleanup list
        throw err;
      }
    }

    // 12. Apply openclaw.partial.json if present
    const configKeysApplied: string[] = [];
    const configKeysSkipped: string[] = [];
    const partialConfigPath = path.join(finalProfileDir, "openclaw.partial.json");
    if (await fileExists(partialConfigPath)) {
      const configPath = opts.configPath ?? resolveConfigPath(process.env, stateDir);
      let partialConfig: Record<string, unknown> = {};
      try {
        const raw = await fs.readFile(partialConfigPath, "utf8");
        partialConfig = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        // Non-fatal — skip config apply if partial config is unreadable.
      }
      if (Object.keys(partialConfig).length > 0) {
        const result = await applyPartialConfig({ slug, partialConfig, configPath, stateDir });
        configKeysApplied.push(...result.applied);
        configKeysSkipped.push(...result.skipped);
      }
    }

    // 13. Check requiredProviders against configured providers
    const requiredProvidersMissing: string[] = [];
    if (manifest.requiredProviders && manifest.requiredProviders.length > 0) {
      const configPath = opts.configPath ?? resolveConfigPath(process.env, stateDir);
      let configuredProviders: string[] = [];
      try {
        const raw = await fs.readFile(configPath, "utf8");
        const cfg = JSON.parse(raw) as {
          auth?: { providers?: Record<string, unknown> };
          providers?: Record<string, unknown>;
        };
        // Support both auth.providers and top-level providers
        configuredProviders = [
          ...Object.keys(cfg.auth?.providers ?? {}),
          ...Object.keys(cfg.providers ?? {}),
        ];
      } catch {
        // Config unreadable — report all as missing
      }
      for (const provider of manifest.requiredProviders) {
        if (!configuredProviders.includes(provider)) {
          requiredProvidersMissing.push(provider);
        }
      }
    }

    // 14. Activate profile unless suppressed
    if (!opts.noActivate && !opts.sandbox) {
      await fs.mkdir(profilesDir, { recursive: true });
      await fs.writeFile(path.join(profilesDir, ".active"), slug, "utf8");
    }

    // 15. Build setup checklist
    const setupChecklist: string[] = [];
    for (const provider of requiredProvidersMissing) {
      setupChecklist.push(`Configure provider: ${provider}`);
    }
    if (userMdScaffolded) {
      setupChecklist.push("Fill in USER.md with your personal context");
    }
    if (memoryMdScaffolded) {
      setupChecklist.push("Add credentials to MEMORY.md");
    }

    return {
      slug,
      name: manifest.name,
      filesWritten,
      configKeysApplied,
      configKeysSkipped,
      requiredProvidersMissing,
      setupChecklist,
    };
  } finally {
    for (const tmpDir of tempDirs) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }
}
