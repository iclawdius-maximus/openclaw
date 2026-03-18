import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../profiles/merge.js", () => ({
  mergeBundle: vi.fn(),
}));
vi.mock("../../profiles/configMerge.js", () => ({
  applyPartialConfig: vi.fn(),
}));

import { mergeBundle } from "../../profiles/merge.js";
import { profileSyncCommand } from "./sync.js";

const mockMergeBundle = vi.mocked(mergeBundle);

const mockRuntime = {
  log: vi.fn(),
  error: vi.fn(),
  exit: vi.fn(),
};

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Create a temp state dir; profiles go under {stateDir}/profiles/ */
async function createTempStateDir(): Promise<{ stateDir: string; profilesBase: string }> {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-state-test-"));
  const profilesBase = path.join(stateDir, "profiles");
  await fs.mkdir(profilesBase, { recursive: true });
  return { stateDir, profilesBase };
}

/** Create a profile directory with optional .origin, .pinned, and snapshot files */
async function createProfile(
  profilesBase: string,
  slug: string,
  opts: {
    origin?: string;
    pinned?: boolean;
    snapshotFiles?: Record<string, string>;
  },
): Promise<string> {
  const profileDir = path.join(profilesBase, slug);
  await fs.mkdir(profileDir, { recursive: true });
  if (opts.origin !== undefined) {
    await fs.writeFile(path.join(profileDir, ".origin"), opts.origin, "utf8");
  }
  if (opts.pinned) {
    await fs.writeFile(path.join(profileDir, ".pinned"), new Date().toISOString(), "utf8");
  }
  if (opts.snapshotFiles) {
    const snapshotDir = path.join(profileDir, ".snapshot");
    await fs.mkdir(snapshotDir, { recursive: true });
    for (const [file, content] of Object.entries(opts.snapshotFiles)) {
      await fs.writeFile(path.join(snapshotDir, file), content, "utf8");
    }
  }
  return profileDir;
}

/** Create a local bundle directory (used as file: origin source) */
async function createBundleDir(files: Record<string, string>): Promise<string> {
  const bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-bundle-test-"));
  for (const [file, content] of Object.entries(files)) {
    const filePath = path.join(bundleDir, file);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
  }
  return bundleDir;
}

describe("profileSyncCommand", () => {
  let stateDir: string;
  let profilesBase: string;
  let bundleDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ stateDir, profilesBase } = await createTempStateDir());
    bundleDir = await createBundleDir({
      "config.json": '{"setting":"new-value"}',
    });
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
    await fs.rm(bundleDir, { recursive: true, force: true });
  });

  it("syncs clean update (no local edits) -> auto-applied, snapshot updated", async () => {
    const profileDir = await createProfile(profilesBase, "test-profile", {
      origin: `file:${bundleDir}`,
      snapshotFiles: { "config.json": '{"setting":"old-value"}' },
    });

    mockMergeBundle.mockResolvedValue({
      autoApplied: [
        {
          file: "config.json",
          action: "auto-apply",
          result: '{"setting":"new-value"}',
        },
      ],
      skipped: [],
      conflicts: [],
      added: [],
      deleted: [],
    });

    const results = await profileSyncCommand(mockRuntime, {
      slug: "test-profile",
      stateDir,
    });

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result.slug).toBe("test-profile");
    expect(result.autoApplied).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.conflicts).toBe(0);
    expect(result.deleted).toBe(0);
    expect(result.dryRun).toBe(false);
    expect(result.pendingConflicts).toHaveLength(0);

    // Workspace file should have new content
    const workspaceContent = await fs.readFile(path.join(profileDir, "config.json"), "utf8");
    expect(workspaceContent).toBe('{"setting":"new-value"}');

    // Snapshot should reflect the applied change
    const snapshotContent = await fs.readFile(
      path.join(profileDir, ".snapshot", "config.json"),
      "utf8",
    );
    expect(snapshotContent).toBe('{"setting":"new-value"}');

    // .last-synced should have been written
    const lastSynced = await fs.readFile(path.join(profileDir, ".last-synced"), "utf8");
    expect(lastSynced).toBeTruthy();

    expect(mockMergeBundle).toHaveBeenCalledOnce();
  });

  it("syncs with no changes -> all skipped", async () => {
    await createProfile(profilesBase, "no-changes-profile", {
      origin: `file:${bundleDir}`,
    });

    mockMergeBundle.mockResolvedValue({
      autoApplied: [],
      skipped: [
        { file: "config.json", action: "skip" },
        { file: "other.json", action: "skip" },
      ],
      conflicts: [],
      added: [],
      deleted: [],
    });

    const results = await profileSyncCommand(mockRuntime, {
      slug: "no-changes-profile",
      stateDir,
    });

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result.skipped).toBe(2);
    expect(result.autoApplied).toBe(0);
    expect(result.conflicts).toBe(0);
    expect(result.deleted).toBe(0);
  });

  it("skips pinned profile entirely", async () => {
    await createProfile(profilesBase, "pinned-profile", {
      origin: `file:${bundleDir}`,
      pinned: true,
    });

    const results = await profileSyncCommand(mockRuntime, {
      slug: "pinned-profile",
      stateDir,
    });

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result.skipped).toBe(1);
    expect(result.autoApplied).toBe(0);
    // mergeBundle must not be called for pinned profiles
    expect(mockMergeBundle).not.toHaveBeenCalled();
  });

  it("dryRun=true -> no files written, result counts accurate", async () => {
    const profileDir = await createProfile(profilesBase, "dry-run-profile", {
      origin: `file:${bundleDir}`,
      snapshotFiles: { "config.json": '{"setting":"old-value"}' },
    });

    mockMergeBundle.mockResolvedValue({
      autoApplied: [
        {
          file: "config.json",
          action: "auto-apply",
          result: '{"setting":"new-value"}',
        },
      ],
      skipped: [],
      conflicts: [],
      added: [],
      deleted: [],
    });

    const results = await profileSyncCommand(mockRuntime, {
      slug: "dry-run-profile",
      stateDir,
      dryRun: true,
    });

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result.autoApplied).toBe(1);
    expect(result.dryRun).toBe(true);

    // Workspace file must NOT have been written
    const workspaceFileExists = await fileExists(path.join(profileDir, "config.json"));
    expect(workspaceFileExists).toBe(false);

    // .last-synced must NOT have been written
    const lastSyncedExists = await fileExists(path.join(profileDir, ".last-synced"));
    expect(lastSyncedExists).toBe(false);

    // Snapshot file must NOT have changed
    const snapshotContent = await fs.readFile(
      path.join(profileDir, ".snapshot", "config.json"),
      "utf8",
    );
    expect(snapshotContent).toBe('{"setting":"old-value"}');
  });

  it("fetch failure -> snapshot not modified", async () => {
    const profileDir = await createProfile(profilesBase, "fail-profile", {
      // Points to a path that does not exist
      origin: "file:/nonexistent/bundle-path-that-does-not-exist",
      snapshotFiles: { "config.json": '{"setting":"original"}' },
    });

    // profileSyncCommand should throw because the fetch fails
    await expect(
      profileSyncCommand(mockRuntime, {
        slug: "fail-profile",
        stateDir,
      }),
    ).rejects.toThrow();

    // mergeBundle must never have been reached
    expect(mockMergeBundle).not.toHaveBeenCalled();

    // Snapshot content must be unchanged
    const snapshotContent = await fs.readFile(
      path.join(profileDir, ".snapshot", "config.json"),
      "utf8",
    );
    expect(snapshotContent).toBe('{"setting":"original"}');

    // No .last-synced file should exist
    const lastSyncedExists = await fileExists(path.join(profileDir, ".last-synced"));
    expect(lastSyncedExists).toBe(false);
  });
});
