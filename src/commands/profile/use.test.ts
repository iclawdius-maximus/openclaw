import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeEnv } from "../../runtime.js";
import { profileExitCommand } from "./exit.js";
import { profileUseCommand } from "./use.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSilentRuntime(): RuntimeEnv {
  return {
    log: () => {},
    error: () => {},
    exit: (code) => {
      throw new Error(`exit ${code}`);
    },
  };
}

/** Create a minimal profile directory under stateDir/profiles/<slug>/ */
async function scaffoldProfile(
  stateDir: string,
  slug: string,
  opts: {
    name?: string;
    workspaceFiles?: Record<string, string>; // filename -> content
    tiers?: Record<string, string>; // filename -> tier
  } = {},
): Promise<void> {
  const profileDir = path.join(stateDir, "profiles", slug);
  await fs.mkdir(path.join(profileDir, "workspace"), { recursive: true });

  const manifest = {
    version: "1",
    slug,
    name: opts.name ?? slug,
    sync: { tiers: opts.tiers ?? {} },
  };
  await fs.writeFile(path.join(profileDir, "profile.json"), JSON.stringify(manifest), "utf-8");

  for (const [file, content] of Object.entries(opts.workspaceFiles ?? {})) {
    await fs.writeFile(path.join(profileDir, "workspace", file), content, "utf-8");
  }
}

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

let stateDir: string;
let liveWorkspaceDir: string;
const runtime = makeSilentRuntime();

beforeEach(async () => {
  // Create isolated temp dirs for each test.
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "profiles-task8-"));
  stateDir = path.join(base, "state");
  liveWorkspaceDir = path.join(base, "live");
  await fs.mkdir(stateDir, { recursive: true });
  await fs.mkdir(liveWorkspaceDir, { recursive: true });
});

afterEach(async () => {
  // Remove temp dir tree created in beforeEach.
  const base = path.dirname(stateDir);
  await fs.rm(base, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("profileUseCommand — normal mode", () => {
  it("copies managed workspace files to live workspace and writes .active", async () => {
    await scaffoldProfile(stateDir, "work", {
      name: "Work",
      workspaceFiles: { "CLAUDE.md": "# Work profile" },
    });

    const result = await profileUseCommand(runtime, {
      slug: "work",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.slug).toBe("work");
    expect(result.name).toBe("Work");
    expect(result.sandbox).toBe(false);
    expect(result.filesApplied).toContain("CLAUDE.md");
    expect(result.filesSkipped).toHaveLength(0);

    // File should be present in live workspace.
    const content = await fs.readFile(path.join(liveWorkspaceDir, "CLAUDE.md"), "utf-8");
    expect(content).toBe("# Work profile");

    // .active written
    const active = await fs.readFile(path.join(stateDir, "profiles", ".active"), "utf-8");
    expect(active.trim()).toBe("work");
  });

  it("skips user-owned files (USER.md, MEMORY.md)", async () => {
    await scaffoldProfile(stateDir, "work", {
      name: "Work",
      workspaceFiles: {
        "CLAUDE.md": "# managed",
        "USER.md": "user content",
        "MEMORY.md": "memory content",
      },
      tiers: {
        "USER.md": "user-owned",
        "MEMORY.md": "user-owned",
      },
    });

    const result = await profileUseCommand(runtime, {
      slug: "work",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.filesApplied).toEqual(["CLAUDE.md"]);
    expect(result.filesSkipped).toContain("USER.md");
    expect(result.filesSkipped).toContain("MEMORY.md");

    // User-owned files must NOT appear in live workspace.
    await expect(fs.access(path.join(liveWorkspaceDir, "USER.md"))).rejects.toThrow();
    await expect(fs.access(path.join(liveWorkspaceDir, "MEMORY.md"))).rejects.toThrow();
  });

  it("skips files that already exist in live workspace (OD-1)", async () => {
    await scaffoldProfile(stateDir, "work", {
      name: "Work",
      workspaceFiles: { "CLAUDE.md": "profile version" },
    });

    // Pre-populate live workspace with a different version.
    await fs.writeFile(path.join(liveWorkspaceDir, "CLAUDE.md"), "existing user version", "utf-8");

    const result = await profileUseCommand(runtime, {
      slug: "work",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.filesApplied).toHaveLength(0);
    expect(result.filesSkipped).toContain("CLAUDE.md");

    // Existing file must be unchanged.
    const content = await fs.readFile(path.join(liveWorkspaceDir, "CLAUDE.md"), "utf-8");
    expect(content).toBe("existing user version");
  });
});

describe("profileUseCommand — sandbox mode", () => {
  it("writes .overlay and skips file copies", async () => {
    await scaffoldProfile(stateDir, "demo", {
      name: "Demo",
      workspaceFiles: { "CLAUDE.md": "# demo" },
    });

    const result = await profileUseCommand(runtime, {
      slug: "demo",
      sandbox: true,
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    expect(result.sandbox).toBe(true);
    expect(result.filesApplied).toHaveLength(0);

    // .overlay must contain the path to the profile workspace.
    const overlayContent = await fs.readFile(path.join(stateDir, "profiles", ".overlay"), "utf-8");
    expect(overlayContent).toContain("demo");
    expect(overlayContent).toContain("workspace");

    // .active written.
    const active = await fs.readFile(path.join(stateDir, "profiles", ".active"), "utf-8");
    expect(active.trim()).toBe("demo");

    // Live workspace must be untouched.
    const liveFiles = await fs.readdir(liveWorkspaceDir);
    expect(liveFiles).toHaveLength(0);
  });
});

describe("profileExitCommand", () => {
  it("removes .overlay and clears .active after sandbox use", async () => {
    await scaffoldProfile(stateDir, "demo", { name: "Demo" });

    await profileUseCommand(runtime, {
      slug: "demo",
      sandbox: true,
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    const result = await profileExitCommand(runtime, { stateDir });

    expect(result.wasActive).toBe("demo");
    expect(result.wasSandbox).toBe(true);

    // .overlay must be deleted.
    await expect(fs.access(path.join(stateDir, "profiles", ".overlay"))).rejects.toThrow();

    // .active must be cleared.
    await expect(fs.access(path.join(stateDir, "profiles", ".active"))).rejects.toThrow();
  });

  it("clears .active after normal use (no .overlay)", async () => {
    await scaffoldProfile(stateDir, "work", { name: "Work" });

    await profileUseCommand(runtime, {
      slug: "work",
      stateDir,
      workspaceDir: liveWorkspaceDir,
    });

    const result = await profileExitCommand(runtime, { stateDir });

    expect(result.wasActive).toBe("work");
    expect(result.wasSandbox).toBe(false);

    // .active must be cleared.
    await expect(fs.access(path.join(stateDir, "profiles", ".active"))).rejects.toThrow();
  });

  it("returns null wasActive when no profile is active", async () => {
    const result = await profileExitCommand(runtime, { stateDir });
    expect(result.wasActive).toBeNull();
    expect(result.wasSandbox).toBe(false);
  });
});
