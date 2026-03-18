import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listProfiles,
  readActiveProfile,
  readProfile,
  readSnapshot,
  readWorkspaceFile,
  removeProfile,
  resolveProfileDir,
  resolveProfilesDir,
  writeActiveProfile,
  writeProfile,
  writeSnapshot,
  writeWorkspaceFile,
} from "./storage.js";
import type { ProfileManifest } from "./storage.js";

// Each test gets its own isolated temp dir via OPENCLAW_STATE_DIR.
let tmpDir: string;
let testEnv: NodeJS.ProcessEnv;

beforeEach(async () => {
  tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "openclaw-profiles-test-"));
  testEnv = { OPENCLAW_STATE_DIR: tmpDir };
});

afterEach(async () => {
  await fsPromises.rm(tmpDir, { recursive: true, force: true });
});

// ─── Path helpers ──────────────────────────────────────────────────────────────

describe("resolveProfilesDir", () => {
  it("returns <stateDir>/profiles", () => {
    expect(resolveProfilesDir(testEnv)).toBe(path.join(tmpDir, "profiles"));
  });
});

describe("resolveProfileDir", () => {
  it("returns <stateDir>/profiles/<slug>", () => {
    expect(resolveProfileDir("my-profile", testEnv)).toBe(
      path.join(tmpDir, "profiles", "my-profile"),
    );
  });
});

// ─── Write / read round-trip ───────────────────────────────────────────────────

const sampleManifest: ProfileManifest = {
  name: "My Profile",
  slug: "my-profile",
  version: "1.0.0",
  description: "A test profile",
  author: "tester",
};

describe("writeProfile / readProfile round-trip", () => {
  it("persists manifest and meta then reads them back", async () => {
    const importedAt = new Date("2026-01-01T00:00:00Z").toISOString();
    await writeProfile(
      "my-profile",
      sampleManifest,
      { origin: "https://example.com/profile.zip", version: "1.0.0", importedAt },
      testEnv,
    );

    const profile = await readProfile("my-profile", testEnv);
    expect(profile.manifest).toMatchObject({
      name: "My Profile",
      slug: "my-profile",
      version: "1.0.0",
    });
    expect(profile.meta.slug).toBe("my-profile");
    expect(profile.meta.origin).toBe("https://example.com/profile.zip");
    expect(profile.meta.version).toBe("1.0.0");
    expect(profile.meta.importedAt).toBe(importedAt);
  });

  it("persists lastSynced when provided", async () => {
    const lastSynced = "2026-03-01T12:00:00Z";
    await writeProfile(
      "sync-profile",
      { ...sampleManifest, slug: "sync-profile" },
      { origin: "x", version: "1.0.0", importedAt: "2026-01-01T00:00:00Z", lastSynced },
      testEnv,
    );
    const profile = await readProfile("sync-profile", testEnv);
    expect(profile.meta.lastSynced).toBe(lastSynced);
  });

  it("throws when profile does not exist", async () => {
    await expect(readProfile("no-such-profile", testEnv)).rejects.toThrow("Profile not found");
  });
});

// ─── listProfiles ──────────────────────────────────────────────────────────────

describe("listProfiles", () => {
  it("returns empty array when profiles dir does not exist", async () => {
    const profiles = await listProfiles(testEnv);
    expect(profiles).toEqual([]);
  });

  it("returns all installed profiles", async () => {
    const importedAt = "2026-01-01T00:00:00Z";
    await writeProfile(
      "alpha",
      { ...sampleManifest, slug: "alpha", name: "Alpha" },
      { origin: "a", version: "1.0.0", importedAt },
      testEnv,
    );
    await writeProfile(
      "beta",
      { ...sampleManifest, slug: "beta", name: "Beta" },
      { origin: "b", version: "2.0.0", importedAt },
      testEnv,
    );

    const profiles = await listProfiles(testEnv);
    const slugs = profiles.map((p) => p.meta.slug).toSorted();
    expect(slugs).toEqual(["alpha", "beta"]);
  });
});

// ─── removeProfile ─────────────────────────────────────────────────────────────

describe("removeProfile", () => {
  it("deletes the profile directory", async () => {
    await writeProfile(
      "to-remove",
      { ...sampleManifest, slug: "to-remove" },
      { origin: "x", version: "1.0.0", importedAt: "2026-01-01T00:00:00Z" },
      testEnv,
    );

    const profileDir = resolveProfileDir("to-remove", testEnv);
    const statBefore = await fsPromises.stat(profileDir);
    expect(statBefore.isDirectory()).toBe(true);

    await removeProfile("to-remove", testEnv);

    await expect(fsPromises.stat(profileDir)).rejects.toThrow();
  });

  it("does not throw when profile does not exist", async () => {
    await expect(removeProfile("ghost", testEnv)).resolves.not.toThrow();
  });
});

// ─── Snapshot round-trip ──────────────────────────────────────────────────────

describe("writeSnapshot / readSnapshot", () => {
  it("returns null for missing snapshot files", async () => {
    const content = await readSnapshot("my-profile", "config.json", testEnv);
    expect(content).toBeNull();
  });

  it("persists and reads back snapshot content", async () => {
    await writeSnapshot("my-profile", "config.json", '{"foo":"bar"}', testEnv);
    const content = await readSnapshot("my-profile", "config.json", testEnv);
    expect(content).toBe('{"foo":"bar"}');
  });

  it("supports nested snapshot paths", async () => {
    await writeSnapshot("my-profile", "subdir/data.txt", "hello", testEnv);
    const content = await readSnapshot("my-profile", "subdir/data.txt", testEnv);
    expect(content).toBe("hello");
  });
});

// ─── Workspace file round-trip ────────────────────────────────────────────────

describe("writeWorkspaceFile / readWorkspaceFile", () => {
  it("returns null for missing workspace files", async () => {
    const content = await readWorkspaceFile("my-profile", "notes.md", testEnv);
    expect(content).toBeNull();
  });

  it("persists and reads back workspace content", async () => {
    await writeWorkspaceFile("my-profile", "notes.md", "# My notes", testEnv);
    const content = await readWorkspaceFile("my-profile", "notes.md", testEnv);
    expect(content).toBe("# My notes");
  });
});

// ─── Active profile pointer ───────────────────────────────────────────────────

describe("readActiveProfile / writeActiveProfile", () => {
  it("returns null when .active file is missing", () => {
    expect(readActiveProfile(testEnv)).toBeNull();
  });

  it("returns null when .active file is empty", () => {
    writeActiveProfile(null, testEnv);
    expect(readActiveProfile(testEnv)).toBeNull();
  });

  it("returns the slug written by writeActiveProfile", () => {
    writeActiveProfile("my-profile", testEnv);
    expect(readActiveProfile(testEnv)).toBe("my-profile");
  });

  it("clears the active profile when null is written", () => {
    writeActiveProfile("some-profile", testEnv);
    writeActiveProfile(null, testEnv);
    expect(readActiveProfile(testEnv)).toBeNull();
  });
});
