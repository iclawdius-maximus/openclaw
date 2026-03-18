import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PROFILE_CONFIG_ALLOWLIST,
  applyPartialConfig,
  readAppliedKeys,
  revertPartialConfig,
  writeAppliedKeys,
} from "./configMerge.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "openclaw-configmerge-test-"));
});

afterEach(async () => {
  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

function configPath(): string {
  return path.join(tmpDir, "openclaw.json");
}

async function writeConfig(obj: Record<string, unknown>): Promise<void> {
  await fs.promises.writeFile(configPath(), JSON.stringify(obj, null, 2), "utf-8");
}

async function readConfig(): Promise<Record<string, unknown>> {
  const raw = await fs.promises.readFile(configPath(), "utf-8");
  return JSON.parse(raw) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// PROFILE_CONFIG_ALLOWLIST
// ---------------------------------------------------------------------------

describe("PROFILE_CONFIG_ALLOWLIST", () => {
  it("contains the expected keys", () => {
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("models");
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("agents");
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("commands");
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("hooks");
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("tools");
    expect(PROFILE_CONFIG_ALLOWLIST).toContain("meta.lastTouchedVersion");
  });
});

// ---------------------------------------------------------------------------
// readAppliedKeys / writeAppliedKeys
// ---------------------------------------------------------------------------

describe("readAppliedKeys / writeAppliedKeys", () => {
  it("returns empty array when no file exists", async () => {
    const keys = await readAppliedKeys("my-slug", tmpDir);
    expect(keys).toEqual([]);
  });

  it("round-trips keys via write/read", async () => {
    await writeAppliedKeys("my-slug", ["models", "hooks"], tmpDir);
    const keys = await readAppliedKeys("my-slug", tmpDir);
    expect(keys).toEqual(["models", "hooks"]);
  });

  it("stores keys file under profiles/<slug>/.applied-keys", async () => {
    await writeAppliedKeys("slug-a", ["tools"], tmpDir);
    const filePath = path.join(tmpDir, "profiles", "slug-a", ".applied-keys");
    const content = await fs.promises.readFile(filePath, "utf-8");
    expect(content).toBe("tools\n");
  });

  it("overwrites previous keys on subsequent write", async () => {
    await writeAppliedKeys("slug-b", ["models"], tmpDir);
    await writeAppliedKeys("slug-b", ["hooks", "tools"], tmpDir);
    const keys = await readAppliedKeys("slug-b", tmpDir);
    expect(keys).toEqual(["hooks", "tools"]);
  });
});

// ---------------------------------------------------------------------------
// applyPartialConfig
// ---------------------------------------------------------------------------

describe("applyPartialConfig", () => {
  it("applies models.aliases when config has no models key", async () => {
    await writeConfig({});

    const partial = { models: { aliases: { gpt4: "gpt-4o" } } };
    const result = await applyPartialConfig({
      slug: "test-profile",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.applied).toContain("models");
    expect(result.skipped).not.toContain("models");

    const saved = await readConfig();
    expect((saved as { models?: { aliases?: Record<string, string> } }).models?.aliases).toEqual({
      gpt4: "gpt-4o",
    });
  });

  it("skips key and records in skipped[] when user already has that key", async () => {
    await writeConfig({ models: { default: "gpt-4o" } });

    const partial = { models: { default: "claude-3" } };
    const result = await applyPartialConfig({
      slug: "test-profile",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.skipped).toContain("models");
    expect(result.applied).not.toContain("models");

    // User's value must be preserved
    const saved = await readConfig();
    expect((saved as { models?: { default?: string } }).models?.default).toBe("gpt-4o");
  });

  it("handles nested dot-path allowlist key (meta.lastTouchedVersion)", async () => {
    await writeConfig({});

    const partial = { meta: { lastTouchedVersion: "1.2.3" } };
    const result = await applyPartialConfig({
      slug: "test-profile",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.applied).toContain("meta.lastTouchedVersion");

    const saved = await readConfig();
    expect((saved as { meta?: { lastTouchedVersion?: string } }).meta?.lastTouchedVersion).toBe(
      "1.2.3",
    );
  });

  it("skips nested dot-path key when user already has that value", async () => {
    await writeConfig({ meta: { lastTouchedVersion: "0.0.1" } });

    const partial = { meta: { lastTouchedVersion: "9.9.9" } };
    const result = await applyPartialConfig({
      slug: "test-profile",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.skipped).toContain("meta.lastTouchedVersion");

    const saved = await readConfig();
    expect((saved as { meta?: { lastTouchedVersion?: string } }).meta?.lastTouchedVersion).toBe(
      "0.0.1",
    );
  });

  it("only applies keys in the allowlist (ignores other partialConfig keys)", async () => {
    await writeConfig({});

    const partial = {
      models: { default: "gpt-4o" },
      gateway: { mode: "remote" }, // NOT in allowlist
    };
    const result = await applyPartialConfig({
      slug: "test-profile",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.applied).toContain("models");

    const saved = await readConfig();
    // gateway should not have been applied
    expect((saved as { gateway?: unknown }).gateway).toBeUndefined();
  });

  it("tracks applied keys in .applied-keys file", async () => {
    await writeConfig({});

    const partial = { models: { default: "gpt-4o" }, hooks: { preRun: "echo hi" } };
    await applyPartialConfig({
      slug: "track-test",
      partialConfig: partial,
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const tracked = await readAppliedKeys("track-test", tmpDir);
    expect(tracked).toContain("models");
    expect(tracked).toContain("hooks");
  });

  it("accumulates applied keys across multiple calls", async () => {
    await writeConfig({});

    await applyPartialConfig({
      slug: "acc-slug",
      partialConfig: { models: { default: "gpt-4o" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });
    await applyPartialConfig({
      slug: "acc-slug",
      partialConfig: { hooks: { preRun: "echo hi" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const tracked = await readAppliedKeys("acc-slug", tmpDir);
    expect(tracked).toContain("models");
    expect(tracked).toContain("hooks");
  });

  it("writes backup before modifying config", async () => {
    await writeConfig({ agents: { timeout: 30 } });

    await applyPartialConfig({
      slug: "backup-slug",
      partialConfig: { models: { default: "gpt-4o" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const backupPath = path.join(
      tmpDir,
      "profiles",
      "backup-slug",
      ".openclaw.json.pre-backup-slug",
    );
    const backupExists = await fs.promises
      .access(backupPath)
      .then(() => true)
      .catch(() => false);
    expect(backupExists).toBe(true);

    const backupContent = JSON.parse(await fs.promises.readFile(backupPath, "utf-8")) as Record<
      string,
      unknown
    >;
    // Backup should reflect the state BEFORE models was applied
    expect((backupContent as { agents?: { timeout?: number } }).agents?.timeout).toBe(30);
    expect((backupContent as { models?: unknown }).models).toBeUndefined();
  });

  it("returns empty applied[] and no file changes when partial has no allowlisted keys", async () => {
    await writeConfig({ gateway: { mode: "local" } });

    const result = await applyPartialConfig({
      slug: "no-op-slug",
      partialConfig: { gateway: { mode: "remote" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.applied).toEqual([]);
    const saved = await readConfig();
    expect((saved as { gateway?: { mode?: string } }).gateway?.mode).toBe("local");
  });

  it("creates config file when it does not exist yet", async () => {
    // Don't call writeConfig — configPath() does not exist
    const result = await applyPartialConfig({
      slug: "new-config-slug",
      partialConfig: { tools: { allowed: ["read"] } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(result.applied).toContain("tools");
    const saved = await readConfig();
    expect((saved as { tools?: { allowed?: string[] } }).tools?.allowed).toEqual(["read"]);
  });
});

// ---------------------------------------------------------------------------
// revertPartialConfig
// ---------------------------------------------------------------------------

describe("revertPartialConfig", () => {
  it("removes applied keys from config using backup", async () => {
    await writeConfig({});

    await applyPartialConfig({
      slug: "rev-slug",
      partialConfig: { models: { default: "gpt-4o" }, hooks: { preRun: "echo hi" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const reverted = await revertPartialConfig({
      slug: "rev-slug",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(reverted).toContain("models");
    expect(reverted).toContain("hooks");

    const saved = await readConfig();
    expect((saved as { models?: unknown }).models).toBeUndefined();
    expect((saved as { hooks?: unknown }).hooks).toBeUndefined();
  });

  it("returns empty array when no keys were applied", async () => {
    await writeConfig({});

    const reverted = await revertPartialConfig({
      slug: "empty-slug",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(reverted).toEqual([]);
  });

  it("clears .applied-keys after revert", async () => {
    await writeConfig({});

    await applyPartialConfig({
      slug: "clear-slug",
      partialConfig: { models: { default: "gpt-4o" } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    await revertPartialConfig({
      slug: "clear-slug",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const remaining = await readAppliedKeys("clear-slug", tmpDir);
    expect(remaining).toEqual([]);
  });

  it("falls back to manual key removal when no backup exists", async () => {
    // Write a config with tools and manually write .applied-keys without a backup
    await writeConfig({ tools: { allowed: ["read"] }, gateway: { mode: "local" } });
    await writeAppliedKeys("manual-slug", ["tools"], tmpDir);

    const reverted = await revertPartialConfig({
      slug: "manual-slug",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    expect(reverted).toContain("tools");
    const saved = await readConfig();
    expect((saved as { tools?: unknown }).tools).toBeUndefined();
    // Other keys untouched
    expect((saved as { gateway?: { mode?: string } }).gateway?.mode).toBe("local");
  });
});

// ---------------------------------------------------------------------------
// Round-trip: apply then revert -> config restored to original
// ---------------------------------------------------------------------------

describe("round-trip apply → revert", () => {
  it("restores config to its exact pre-apply state", async () => {
    const original = { gateway: { mode: "local" }, agents: { timeout: 60 } };
    await writeConfig(original);

    await applyPartialConfig({
      slug: "round-trip-slug",
      partialConfig: {
        models: { default: "gpt-4o" },
        hooks: { preRun: "echo hi" },
      },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    // After apply, new keys should be present
    const afterApply = await readConfig();
    expect((afterApply as { models?: unknown }).models).toBeDefined();
    expect((afterApply as { hooks?: unknown }).hooks).toBeDefined();

    await revertPartialConfig({
      slug: "round-trip-slug",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    // After revert, config should match original
    const afterRevert = await readConfig();
    expect(afterRevert).toEqual(original);
  });

  it("applied-keys is empty after full round-trip", async () => {
    await writeConfig({});

    await applyPartialConfig({
      slug: "rt-slug2",
      partialConfig: { tools: { allowed: ["read"] } },
      configPath: configPath(),
      stateDir: tmpDir,
    });

    await revertPartialConfig({
      slug: "rt-slug2",
      configPath: configPath(),
      stateDir: tmpDir,
    });

    const remaining = await readAppliedKeys("rt-slug2", tmpDir);
    expect(remaining).toEqual([]);
  });
});
