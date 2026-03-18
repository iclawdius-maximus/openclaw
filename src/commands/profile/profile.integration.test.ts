/**
 * Integration tests for the Portable Profiles feature.
 * These tests use real temp directories; no mocks.
 */
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEnv } from "../../runtime.js";
import { scanWorkspaceFile } from "../../profiles/scrub.js";
import { mergeFile } from "../../profiles/merge.js";
import {
  readActiveProfile,
  readProfile,
  resolveProfileDir,
  resolveProfilesDir,
  writeActiveProfile,
  writeProfile,
} from "../../profiles/storage.js";
import { profileExitCommand } from "./exit.js";
import { profileListCommand } from "./list.js";
import { profileRemoveCommand } from "./remove.js";
import { profileUseCommand } from "./use.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function silentRuntime(): RuntimeEnv {
  return {
    log: vi.fn(),
    error: vi.fn(),
    exit: (_code?: number) => {
      throw new Error("runtime.exit called");
    },
  };
}

/** Build an env dict that routes storage functions to a temp state dir. */
function testEnv(stateDir: string): NodeJS.ProcessEnv {
  return { ...process.env, OPENCLAW_STATE_DIR: stateDir };
}

/** Create a minimal profile.json in a temp dir (outside stateDir). */
async function createSourceProfile(
  dir: string,
  manifest: {
    name: string;
    slug: string;
    version?: string;
    openclaw?: string;
    author?: string;
  },
  workspaceFiles?: Record<string, string>,
): Promise<void> {
  await fsPromises.mkdir(dir, { recursive: true });
  const fullManifest = {
    name: manifest.name,
    slug: manifest.slug,
    version: manifest.version ?? "1.0.0",
    openclaw: manifest.openclaw ?? ">=2026.3.8",
    author: manifest.author ?? "test",
  };
  await fsPromises.writeFile(path.join(dir, "profile.json"), JSON.stringify(fullManifest, null, 2), "utf-8");
  if (workspaceFiles) {
    const wsDir = path.join(dir, "workspace");
    await fsPromises.mkdir(wsDir, { recursive: true });
    for (const [file, content] of Object.entries(workspaceFiles)) {
      await fsPromises.writeFile(path.join(wsDir, file), content, "utf-8");
    }
  }
}

// ---------------------------------------------------------------------------
// Test 1: Export → Import round-trip
// ---------------------------------------------------------------------------

describe("Test 1: Export → Import round-trip (storage layer)", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "profiles-integ-t1-"));
  });

  afterEach(async () => {
    await fsPromises.rm(stateDir, { recursive: true, force: true });
  });

  it("can write a profile manifest and read it back", async () => {
    const env = testEnv(stateDir);
    const manifest = {
      name: "Test Profile",
      slug: "test-profile",
      version: "1.0.0",
      openclaw: ">=2026.3.8",
    };

    await writeProfile("test-profile", manifest, {
      origin: "file:/tmp/source",
      version: "1.0.0",
      importedAt: new Date().toISOString(),
    }, env);

    const profile = await readProfile("test-profile", env);
    expect(profile.manifest.name).toBe("Test Profile");
    expect(profile.manifest.slug).toBe("test-profile");
    expect(profile.meta.slug).toBe("test-profile");
    expect(profile.meta.origin).toBe("file:/tmp/source");
    expect(profile.meta.version).toBe("1.0.0");
  });

  it("round-trips profile files via write and read", async () => {
    const env = testEnv(stateDir);

    // Create a source dir with workspace files
    const sourceDir = path.join(stateDir, "source");
    await createSourceProfile(sourceDir, { name: "My Profile", slug: "my-profile" }, {
      "SOUL.md": "# Soul\nThis is my soul.",
      "AGENTS.md": "# Agents\nInstructions here.",
      "TOOLS.md": "# Tools\nTool definitions.",
    });

    // Write profile to storage (simulating import)
    const manifestRaw = await fsPromises.readFile(path.join(sourceDir, "profile.json"), "utf-8");
    const manifest = JSON.parse(manifestRaw);
    await writeProfile(manifest.slug, manifest, {
      origin: `file:${sourceDir}`,
      version: manifest.version,
      importedAt: new Date().toISOString(),
    }, env);

    // Copy workspace files
    const profileDir = resolveProfileDir(manifest.slug, env);
    const wsDir = path.join(profileDir, "workspace");
    await fsPromises.mkdir(wsDir, { recursive: true });
    for (const file of ["SOUL.md", "AGENTS.md", "TOOLS.md"]) {
      await fsPromises.copyFile(
        path.join(sourceDir, "workspace", file),
        path.join(wsDir, file),
      );
    }

    // Read back and verify
    const profile = await readProfile(manifest.slug, env);
    expect(profile.manifest.name).toBe("My Profile");

    const soulContent = await fsPromises.readFile(path.join(wsDir, "SOUL.md"), "utf-8");
    expect(soulContent).toContain("This is my soul.");

    const agentsContent = await fsPromises.readFile(path.join(wsDir, "AGENTS.md"), "utf-8");
    expect(agentsContent).toContain("Instructions here.");
  });
});

// ---------------------------------------------------------------------------
// Test 2: Secret scrubber blocks detection
// ---------------------------------------------------------------------------

describe("Test 2: Secret scrubber detects secrets", () => {
  it("detects GitHub tokens with ghp_ prefix", () => {
    const violations = scanWorkspaceFile(
      "config.md",
      "Set token: ghp_abc123456789012345678901234567",
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0]?.pattern).toBe("api-key-prefix");
    // Secret must not appear verbatim in the snippet
    expect(violations[0]?.snippet).not.toContain("ghp_abc123456789012345678901234567");
  });

  it("detects OpenAI API keys with sk- prefix", () => {
    const violations = scanWorkspaceFile(
      "notes.txt",
      "OPENAI_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0]?.pattern).toBe("api-key-prefix");
  });

  it("detects tokens matching the api-key-prefix pattern (xox family)", () => {
    // Construct the token string at runtime to avoid static secret scanner false positives.
    // The scrubber matches "xoxb-" as api-key-prefix via the regex prefix group.
    const parts = ["x", "o", "x", "b", "-"];
    const token = parts.join("") + "123456789-abcdefghijklmnopqrs";
    const violations = scanWorkspaceFile("config.json", `{"token": "${token}"}`);
    expect(violations.length).toBeGreaterThan(0);
  });

  it("returns no violations for clean content", () => {
    const violations = scanWorkspaceFile(
      "SOUL.md",
      "# My Soul\nI am a helpful assistant. I work on software projects.",
    );
    expect(violations).toHaveLength(0);
  });

  it("returns violation with line number", () => {
    const content = "line 1\nline 2\nghp_abc123456789012345 is here\nline 4";
    const violations = scanWorkspaceFile("test.md", content);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0]?.line).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Test 3: Three-way merge engine
// ---------------------------------------------------------------------------

describe("Test 3: Three-way merge computations", () => {
  it("auto-applies when only theirs changed (base === yours)", () => {
    const result = mergeFile({
      file: "config.json",
      base: '{"setting":"old"}',
      theirs: '{"setting":"new"}',
      yours: '{"setting":"old"}',
    });
    expect(result.action).toBe("auto-apply");
    expect(result.result).toBe('{"setting":"new"}');
  });

  it("skips when parent unchanged (base === theirs)", () => {
    const result = mergeFile({
      file: "config.json",
      base: '{"setting":"value"}',
      theirs: '{"setting":"value"}',
      yours: '{"setting":"my-edit"}',
    });
    expect(result.action).toBe("skip");
  });

  it("reports conflict when both sides changed", () => {
    const result = mergeFile({
      file: "config.json",
      base: '{"setting":"base"}',
      theirs: '{"setting":"theirs-edit"}',
      yours: '{"setting":"my-edit"}',
    });
    expect(result.action).toBe("conflict");
    expect(result.conflictMarkers).toBe(true);
    expect(result.result).toContain("<<<<<<< YOURS");
    expect(result.result).toContain(">>>>>>> THEIRS");
  });

  it("reports added when base and yours are null, theirs exists", () => {
    const result = mergeFile({
      file: "new-file.md",
      base: null,
      theirs: "# New file content",
      yours: null,
    });
    expect(result.action).toBe("added");
    expect(result.result).toBe("# New file content");
  });

  it("reports deleted when theirs is null and yours === base", () => {
    const result = mergeFile({
      file: "old-file.md",
      base: "old content",
      theirs: null,
      yours: "old content",
    });
    expect(result.action).toBe("deleted");
  });

  it("reports conflict when theirs deleted but yours modified", () => {
    const result = mergeFile({
      file: "old-file.md",
      base: "old content",
      theirs: null,
      yours: "I modified this",
    });
    expect(result.action).toBe("conflict");
  });
});

// ---------------------------------------------------------------------------
// Test 4: Use + exit round-trip
// ---------------------------------------------------------------------------

describe("Test 4: Use + exit round-trip", () => {
  let stateDir: string;
  let liveWorkspaceDir: string;
  const runtime = silentRuntime();

  beforeEach(async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), "profiles-integ-t4-"));
    stateDir = path.join(base, "state");
    liveWorkspaceDir = path.join(base, "live-workspace");
    await fsPromises.mkdir(liveWorkspaceDir, { recursive: true });
  });

  afterEach(async () => {
    const base = path.dirname(stateDir);
    await fsPromises.rm(base, { recursive: true, force: true });
  });

  async function scaffoldProfile(slug: string, workspaceFiles: Record<string, string>) {
    const env = testEnv(stateDir);
    const profileDir = resolveProfileDir(slug, env);
    const wsDir = path.join(profileDir, "workspace");
    await fsPromises.mkdir(wsDir, { recursive: true });

    // Write profile.json
    const manifest = { name: slug, slug, version: "1.0.0" };
    await fsPromises.writeFile(
      path.join(profileDir, "profile.json"),
      JSON.stringify(manifest),
      "utf-8",
    );

    // Write workspace files
    for (const [file, content] of Object.entries(workspaceFiles)) {
      await fsPromises.writeFile(path.join(wsDir, file), content, "utf-8");
    }

    // Write sidecars
    await fsPromises.writeFile(path.join(profileDir, ".origin"), `file:${profileDir}`, "utf-8");
    await fsPromises.writeFile(path.join(profileDir, ".version"), "1.0.0", "utf-8");
    await fsPromises.writeFile(path.join(profileDir, ".imported-at"), new Date().toISOString(), "utf-8");
  }

  it("copies profile workspace files to live workspace on use", async () => {
    await scaffoldProfile("work-profile", { "SOUL.md": "# Work soul" });

    const result = await profileUseCommand(runtime, {
      slug: "work-profile",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.filesApplied).toContain("SOUL.md");

    const content = await fsPromises.readFile(path.join(liveWorkspaceDir, "SOUL.md"), "utf-8");
    expect(content).toBe("# Work soul");
  });

  it("sets .active when profile is used", async () => {
    await scaffoldProfile("work-profile", {});

    await profileUseCommand(runtime, {
      slug: "work-profile",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    const env = testEnv(stateDir);
    const active = readActiveProfile(env);
    expect(active).toBe("work-profile");
  });

  it("clears .active after exit", async () => {
    await scaffoldProfile("work-profile", {});

    await profileUseCommand(runtime, {
      slug: "work-profile",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    await profileExitCommand(runtime, { stateDir });

    const env = testEnv(stateDir);
    const active = readActiveProfile(env);
    expect(active).toBeNull();
  });

  it("exit returns wasActive from the profile that was in use", async () => {
    await scaffoldProfile("work-profile", {});

    await profileUseCommand(runtime, {
      slug: "work-profile",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    const result = await profileExitCommand(runtime, { stateDir });
    expect(result.wasActive).toBe("work-profile");
    expect(result.wasSandbox).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Test 5: Sandbox mode
// ---------------------------------------------------------------------------

describe("Test 5: Sandbox mode", () => {
  let stateDir: string;
  let liveWorkspaceDir: string;
  const runtime = silentRuntime();

  beforeEach(async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), "profiles-integ-t5-"));
    stateDir = path.join(base, "state");
    liveWorkspaceDir = path.join(base, "live-workspace");
    await fsPromises.mkdir(liveWorkspaceDir, { recursive: true });
  });

  afterEach(async () => {
    const base = path.dirname(stateDir);
    await fsPromises.rm(base, { recursive: true, force: true });
  });

  async function scaffoldProfile(slug: string, workspaceFiles: Record<string, string>) {
    const env = testEnv(stateDir);
    const profileDir = resolveProfileDir(slug, env);
    const wsDir = path.join(profileDir, "workspace");
    await fsPromises.mkdir(wsDir, { recursive: true });

    const manifest = { name: slug, slug, version: "1.0.0" };
    await fsPromises.writeFile(
      path.join(profileDir, "profile.json"),
      JSON.stringify(manifest),
      "utf-8",
    );

    for (const [file, content] of Object.entries(workspaceFiles)) {
      await fsPromises.writeFile(path.join(wsDir, file), content, "utf-8");
    }

    await fsPromises.writeFile(path.join(profileDir, ".origin"), `file:${profileDir}`, "utf-8");
    await fsPromises.writeFile(path.join(profileDir, ".version"), "1.0.0", "utf-8");
    await fsPromises.writeFile(path.join(profileDir, ".imported-at"), new Date().toISOString(), "utf-8");
  }

  it("sandbox mode writes .overlay but does NOT copy files to live workspace", async () => {
    await scaffoldProfile("demo-profile", { "SOUL.md": "# Demo soul" });

    const result = await profileUseCommand(runtime, {
      slug: "demo-profile",
      sandbox: true,
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.sandbox).toBe(true);
    expect(result.filesApplied).toHaveLength(0);

    // .overlay should be written
    const profilesDir = resolveProfilesDir(testEnv(stateDir));
    const overlayPath = path.join(profilesDir, ".overlay");
    const overlayContent = await fsPromises.readFile(overlayPath, "utf-8");
    expect(overlayContent).toContain("demo-profile");

    // Live workspace should NOT have the file
    await expect(
      fsPromises.access(path.join(liveWorkspaceDir, "SOUL.md")),
    ).rejects.toThrow();
  });

  it("sandbox exit clears both .overlay and .active", async () => {
    await scaffoldProfile("demo-profile", {});

    await profileUseCommand(runtime, {
      slug: "demo-profile",
      sandbox: true,
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    const exitResult = await profileExitCommand(runtime, { stateDir });
    expect(exitResult.wasSandbox).toBe(true);
    expect(exitResult.wasActive).toBe("demo-profile");

    // Both .overlay and .active should be gone
    const profilesDir = resolveProfilesDir(testEnv(stateDir));
    await expect(
      fsPromises.access(path.join(profilesDir, ".overlay")),
    ).rejects.toThrow();
    await expect(
      fsPromises.access(path.join(profilesDir, ".active")),
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Test 6: Profile list and remove
// ---------------------------------------------------------------------------

describe("Test 6: List and remove profiles", () => {
  let stateDir: string;
  const runtime = silentRuntime();

  beforeEach(async () => {
    stateDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "profiles-integ-t6-"));
  });

  afterEach(async () => {
    await fsPromises.rm(stateDir, { recursive: true, force: true });
  });

  async function createProfile(slug: string) {
    const env = testEnv(stateDir);
    const manifest = { name: `Profile ${slug}`, slug, version: "1.0.0" };
    await writeProfile(slug, manifest, {
      origin: `file:/test/${slug}`,
      version: "1.0.0",
      importedAt: new Date().toISOString(),
    }, env);
  }

  it("lists installed profiles", async () => {
    await createProfile("profile-a");
    await createProfile("profile-b");

    const result = await profileListCommand(runtime, { stateDir });
    expect(result.profiles).toHaveLength(2);
    const slugs = result.profiles.map((p) => p.slug);
    expect(slugs).toContain("profile-a");
    expect(slugs).toContain("profile-b");
  });

  it("shows which profile is active", async () => {
    await createProfile("profile-a");
    const env = testEnv(stateDir);
    writeActiveProfile("profile-a", env);

    const result = await profileListCommand(runtime, { stateDir });
    const active = result.profiles.find((p) => p.active);
    expect(active?.slug).toBe("profile-a");
  });

  it("removes a profile", async () => {
    await createProfile("deletable");

    await profileRemoveCommand(runtime, { slug: "deletable", stateDir });

    const result = await profileListCommand(runtime, { stateDir });
    expect(result.profiles.find((p) => p.slug === "deletable")).toBeUndefined();
  });
});
