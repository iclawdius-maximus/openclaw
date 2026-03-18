import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readActiveProfile,
  resolveProfileDir,
  writeActiveProfile,
  writeProfile,
} from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";
import { profileRemoveCommand } from "./remove.js";

function createRuntime(): RuntimeEnv {
  return {
    log: vi.fn(),
    error: vi.fn(),
    exit: vi.fn(),
  } satisfies RuntimeEnv;
}

describe("profileRemoveCommand", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "openclaw-profile-remove-test-"));
  });

  afterEach(async () => {
    await fsPromises.rm(stateDir, { recursive: true, force: true });
  });

  async function seedProfile(
    slug: string,
    opts?: { active?: boolean; workspaceFiles?: string[] },
  ): Promise<void> {
    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
    await writeProfile(
      slug,
      { name: `Profile ${slug}`, slug, version: "1.0.0" },
      { origin: `clawhub:test/${slug}`, importedAt: new Date().toISOString() },
      env,
    );

    if (opts?.active) {
      writeActiveProfile(slug, env);
    }

    if (opts?.workspaceFiles?.length) {
      const workspaceDir = path.join(resolveProfileDir(slug, env), "workspace");
      await fsPromises.mkdir(workspaceDir, { recursive: true });
      for (const file of opts.workspaceFiles) {
        await fsPromises.writeFile(path.join(workspaceDir, file), `content of ${file}`, "utf-8");
      }
    }
  }

  it("removes an existing profile and its directory", async () => {
    await seedProfile("myprofile");
    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
    const profileDir = resolveProfileDir("myprofile", env);

    expect(fs.existsSync(profileDir)).toBe(true);

    const runtime = createRuntime();
    const result = await profileRemoveCommand(runtime, { slug: "myprofile", stateDir });

    expect(result.slug).toBe("myprofile");
    expect(fs.existsSync(profileDir)).toBe(false);
    expect(runtime.log).toHaveBeenCalledWith("Profile Profile myprofile removed");
  });

  it("clears .active when removing the active profile", async () => {
    await seedProfile("activeone", { active: true });
    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };

    expect(readActiveProfile(env)).toBe("activeone");

    const runtime = createRuntime();
    await profileRemoveCommand(runtime, { slug: "activeone", stateDir });

    expect(readActiveProfile(env)).toBeNull();
  });

  it("throws when profile does not exist", async () => {
    const runtime = createRuntime();
    await expect(
      profileRemoveCommand(runtime, { slug: "no-such-profile", stateDir }),
    ).rejects.toThrow("Profile not found: no-such-profile");
  });

  it("preserves workspace files when --keep-workspace is set", async () => {
    const workspaceFiles = ["notes.md", "config.yaml"];
    await seedProfile("keepme", { workspaceFiles });

    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
    const profileDir = resolveProfileDir("keepme", env);
    const workspaceDir = path.join(profileDir, "workspace");

    const runtime = createRuntime();
    const result = await profileRemoveCommand(runtime, {
      slug: "keepme",
      stateDir,
      keepWorkspace: true,
    });

    // Profile metadata (profile.json) should be gone.
    expect(fs.existsSync(path.join(profileDir, "profile.json"))).toBe(false);

    // Workspace files should still be present.
    for (const file of workspaceFiles) {
      expect(fs.existsSync(path.join(workspaceDir, file))).toBe(true);
    }

    // filesRemoved should be empty because workspace was kept.
    expect(result.filesRemoved).toHaveLength(0);
  });
});
