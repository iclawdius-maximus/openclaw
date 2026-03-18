import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEnv } from "../../runtime.js";
import { profileImportCommand } from "./import.js";

// ---------------------------------------------------------------------------
// Mock Wave 1 modules
// ---------------------------------------------------------------------------

const scanProfileBundleMock = vi.hoisted(() => vi.fn());
const applyPartialConfigMock = vi.hoisted(() => vi.fn());

vi.mock("../../profiles/scrub.js", () => ({
  scanProfileBundle: scanProfileBundleMock,
  ALWAYS_EXCLUDED_FILES: [".DS_Store"],
  ALWAYS_EXCLUDED_PATTERNS: [/\.env$/],
}));

vi.mock("../../profiles/configMerge.js", () => ({
  applyPartialConfig: applyPartialConfigMock,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRuntime(): RuntimeEnv {
  return {
    log: vi.fn(),
    error: vi.fn(),
    exit: vi.fn(),
  } satisfies RuntimeEnv;
}

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeProfileJson(
  dir: string,
  overrides: Partial<{
    name: string;
    slug: string;
    version: string;
    requiredProviders: string[];
  }> = {},
): Promise<void> {
  await fs.writeFile(
    path.join(dir, "profile.json"),
    JSON.stringify({
      name: "Test Profile",
      slug: "test-profile",
      version: "1.0.0",
      ...overrides,
    }),
    "utf8",
  );
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("profileImportCommand", () => {
  let stateDir: string;
  let sourceDir: string;
  let toCleanup: string[];

  beforeEach(async () => {
    stateDir = await makeTempDir("openclaw-import-state-");
    sourceDir = await makeTempDir("openclaw-import-source-");
    toCleanup = [stateDir, sourceDir];

    scanProfileBundleMock.mockReset();
    scanProfileBundleMock.mockResolvedValue([]);

    applyPartialConfigMock.mockReset();
    applyPartialConfigMock.mockResolvedValue({ applied: [], skipped: [] });
  });

  afterEach(async () => {
    for (const dir of toCleanup) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // Test: import from local directory writes profile to profiles dir
  // -------------------------------------------------------------------------

  it("imports from a local directory and writes profile to the profiles dir", async () => {
    await writeProfileJson(sourceDir, { name: "My Profile", slug: "my-profile", version: "2.0.0" });
    await fs.mkdir(path.join(sourceDir, "workspace"), { recursive: true });
    await fs.writeFile(path.join(sourceDir, "workspace", "SOUL.md"), "# soul\n", "utf8");

    const result = await profileImportCommand(makeRuntime(), {
      source: sourceDir,
      stateDir,
    });

    expect(result.slug).toBe("my-profile");
    expect(result.name).toBe("My Profile");

    const profileDir = path.join(stateDir, "profiles", "my-profile");
    const profileJsonContent = await fs.readFile(path.join(profileDir, "profile.json"), "utf8");
    const parsed = JSON.parse(profileJsonContent) as { name: string; slug: string };
    expect(parsed.name).toBe("My Profile");
    expect(parsed.slug).toBe("my-profile");

    const workspaceSoul = await fs.readFile(path.join(profileDir, "workspace", "SOUL.md"), "utf8");
    expect(workspaceSoul).toBe("# soul\n");

    // Metadata files written
    expect(await fs.readFile(path.join(profileDir, ".origin"), "utf8")).toBe(sourceDir);
    expect(await fs.readFile(path.join(profileDir, ".version"), "utf8")).toBe("2.0.0");
    expect(await fs.readFile(path.join(profileDir, ".imported-at"), "utf8")).toMatch(
      /^\d{4}-\d{2}-\d{2}T/,
    );
  });

  // -------------------------------------------------------------------------
  // Test: .snapshot/ mirrors workspace/ at import time
  // -------------------------------------------------------------------------

  it("writes .snapshot/ as a copy of workspace/ at import time", async () => {
    await writeProfileJson(sourceDir);
    await fs.mkdir(path.join(sourceDir, "workspace"), { recursive: true });
    await fs.writeFile(path.join(sourceDir, "workspace", "SOUL.md"), "soul content\n", "utf8");
    await fs.writeFile(path.join(sourceDir, "workspace", "AGENTS.md"), "agents content\n", "utf8");

    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    const profileDir = path.join(stateDir, "profiles", "test-profile");
    const snapshotSoul = await fs.readFile(path.join(profileDir, ".snapshot", "SOUL.md"), "utf8");
    const snapshotAgents = await fs.readFile(
      path.join(profileDir, ".snapshot", "AGENTS.md"),
      "utf8",
    );
    expect(snapshotSoul).toBe("soul content\n");
    expect(snapshotAgents).toBe("agents content\n");
  });

  // -------------------------------------------------------------------------
  // Test: profile with security violation aborts import
  // -------------------------------------------------------------------------

  it("aborts import when scanProfileBundle returns violations", async () => {
    await writeProfileJson(sourceDir);
    scanProfileBundleMock.mockResolvedValue([
      { file: "workspace/notes.md", reason: "file contains secret/private key material" },
    ]);

    await expect(
      profileImportCommand(makeRuntime(), { source: sourceDir, stateDir }),
    ).rejects.toThrow(/security violations/i);

    // Profile dir must not have been written
    const profileDir = path.join(stateDir, "profiles", "test-profile");
    await expect(fs.access(profileDir)).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // Test: USER.md and MEMORY.md stubs are scaffolded when absent
  // -------------------------------------------------------------------------

  it("scaffolds USER.md and MEMORY.md when not present in source", async () => {
    await writeProfileJson(sourceDir);

    const result = await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    const profileDir = path.join(stateDir, "profiles", "test-profile");
    const userMd = await fs.readFile(path.join(profileDir, "USER.md"), "utf8");
    const memoryMd = await fs.readFile(path.join(profileDir, "MEMORY.md"), "utf8");

    expect(userMd).toContain("Fill in your personal context");
    expect(memoryMd).toContain("Credentials Only");
    expect(result.filesWritten).toContain("USER.md");
    expect(result.filesWritten).toContain("MEMORY.md");
    expect(result.setupChecklist).toContain("Fill in USER.md with your personal context");
    expect(result.setupChecklist).toContain("Add credentials to MEMORY.md");
  });

  it("does not overwrite USER.md or MEMORY.md when they exist in the source", async () => {
    await writeProfileJson(sourceDir);
    await fs.writeFile(path.join(sourceDir, "USER.md"), "# Custom USER\nmy context\n", "utf8");
    await fs.writeFile(path.join(sourceDir, "MEMORY.md"), "# Custom MEMORY\nmy creds\n", "utf8");

    const result = await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    const profileDir = path.join(stateDir, "profiles", "test-profile");
    const userMd = await fs.readFile(path.join(profileDir, "USER.md"), "utf8");
    const memoryMd = await fs.readFile(path.join(profileDir, "MEMORY.md"), "utf8");

    expect(userMd).toBe("# Custom USER\nmy context\n");
    expect(memoryMd).toBe("# Custom MEMORY\nmy creds\n");

    // Should NOT be in filesWritten (copied from source, not scaffolded)
    expect(result.filesWritten.filter((f) => f === "USER.md")).toHaveLength(1);
    // Checklist should not include stub prompts for pre-existing files
    expect(result.setupChecklist).not.toContain("Fill in USER.md with your personal context");
    expect(result.setupChecklist).not.toContain("Add credentials to MEMORY.md");
  });

  // -------------------------------------------------------------------------
  // Test: --overwrite=false on existing slug throws
  // -------------------------------------------------------------------------

  it("throws when profile already exists and overwrite is not set", async () => {
    await writeProfileJson(sourceDir);

    // First import
    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    // Second import without overwrite
    await expect(
      profileImportCommand(makeRuntime(), { source: sourceDir, stateDir, overwrite: false }),
    ).rejects.toThrow(/already exists/i);
  });

  it("replaces existing profile when overwrite is true", async () => {
    await writeProfileJson(sourceDir, { version: "1.0.0" });
    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    // Update version and re-import
    await writeProfileJson(sourceDir, { version: "2.0.0" });
    const result = await profileImportCommand(makeRuntime(), {
      source: sourceDir,
      stateDir,
      overwrite: true,
    });

    expect(result.slug).toBe("test-profile");
    const profileDir = path.join(stateDir, "profiles", "test-profile");
    const version = await fs.readFile(path.join(profileDir, ".version"), "utf8");
    expect(version).toBe("2.0.0");
  });

  // -------------------------------------------------------------------------
  // Test: --no-activate skips writing .active
  // -------------------------------------------------------------------------

  it("writes .active when noActivate is not set", async () => {
    await writeProfileJson(sourceDir);
    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    const active = await fs.readFile(path.join(stateDir, "profiles", ".active"), "utf8");
    expect(active).toBe("test-profile");
  });

  it("does not write .active when noActivate is true", async () => {
    await writeProfileJson(sourceDir);
    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir, noActivate: true });

    await expect(fs.access(path.join(stateDir, "profiles", ".active"))).rejects.toThrow();
  });

  it("does not write .active when sandbox is true", async () => {
    await writeProfileJson(sourceDir);
    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir, sandbox: true });

    await expect(fs.access(path.join(stateDir, "profiles", ".active"))).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // Test: slug override
  // -------------------------------------------------------------------------

  it("uses opts.slug when provided instead of manifest slug", async () => {
    await writeProfileJson(sourceDir, { slug: "manifest-slug" });

    const result = await profileImportCommand(makeRuntime(), {
      source: sourceDir,
      stateDir,
      slug: "override-slug",
    });

    expect(result.slug).toBe("override-slug");
    await expect(
      fs.access(path.join(stateDir, "profiles", "override-slug")),
    ).resolves.toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Test: clawhub: source throws NotImplemented
  // -------------------------------------------------------------------------

  it("throws for clawhub: sources", async () => {
    await expect(
      profileImportCommand(makeRuntime(), {
        source: "clawhub:some-profile",
        stateDir,
      }),
    ).rejects.toThrow(/not yet implemented/i);
  });

  // -------------------------------------------------------------------------
  // Test: invalid profile.json
  // -------------------------------------------------------------------------

  it("throws when profile.json is missing required fields", async () => {
    await fs.writeFile(
      path.join(sourceDir, "profile.json"),
      JSON.stringify({ name: "Incomplete" }), // missing slug + version
      "utf8",
    );

    await expect(
      profileImportCommand(makeRuntime(), { source: sourceDir, stateDir }),
    ).rejects.toThrow(/missing required fields/i);
  });

  // -------------------------------------------------------------------------
  // Test: applyPartialConfig is called when openclaw.partial.json is present
  // -------------------------------------------------------------------------

  it("calls applyPartialConfig when openclaw.partial.json is present", async () => {
    await writeProfileJson(sourceDir);
    await fs.writeFile(
      path.join(sourceDir, "openclaw.partial.json"),
      JSON.stringify({ theme: "dark" }),
      "utf8",
    );
    applyPartialConfigMock.mockResolvedValue({ applied: ["theme"], skipped: [] });

    const configPath = path.join(stateDir, "openclaw.json");
    await fs.writeFile(configPath, JSON.stringify({}), "utf8");

    const result = await profileImportCommand(makeRuntime(), {
      source: sourceDir,
      stateDir,
      configPath,
    });

    expect(applyPartialConfigMock).toHaveBeenCalledOnce();
    expect(result.configKeysApplied).toEqual(["theme"]);
    expect(result.configKeysSkipped).toEqual([]);
  });

  it("does not call applyPartialConfig when openclaw.partial.json is absent", async () => {
    await writeProfileJson(sourceDir);

    await profileImportCommand(makeRuntime(), { source: sourceDir, stateDir });

    expect(applyPartialConfigMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Test: requiredProviders reported as missing
  // -------------------------------------------------------------------------

  it("reports missing required providers without auto-configuring them", async () => {
    await writeProfileJson(sourceDir, { requiredProviders: ["openai", "anthropic"] });
    const configPath = path.join(stateDir, "openclaw.json");
    await fs.writeFile(
      configPath,
      JSON.stringify({ auth: { providers: { openai: { apiKey: "sk-test" } } } }),
      "utf8",
    );

    const result = await profileImportCommand(makeRuntime(), {
      source: sourceDir,
      stateDir,
      configPath,
    });

    expect(result.requiredProvidersMissing).toEqual(["anthropic"]);
    expect(result.setupChecklist).toContain("Configure provider: anthropic");
  });
});
