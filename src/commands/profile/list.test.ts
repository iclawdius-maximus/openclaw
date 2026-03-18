import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeProfile, writeActiveProfile } from "../../profiles/storage.js";
import type { RuntimeEnv } from "../../runtime.js";
import { profileListCommand } from "./list.js";

function createRuntime(): RuntimeEnv & { logs: string[] } {
  const logs: string[] = [];
  return {
    logs,
    log: vi.fn((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    }),
    error: vi.fn(),
    exit: vi.fn(),
  } satisfies RuntimeEnv & { logs: string[] };
}

describe("profileListCommand", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-profile-list-test-"));
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it("prints helpful message when no profiles installed", async () => {
    const runtime = createRuntime();
    const result = await profileListCommand(runtime, { stateDir });

    expect(result.profiles).toHaveLength(0);
    expect(runtime.log).toHaveBeenCalledWith(
      "No profiles installed. Run: openclaw profile import <source>",
    );
  });

  it("shows table with active marker for active profile", async () => {
    const manifest1 = {
      name: "Work Profile",
      slug: "work",
      version: "1.0.0",
    };
    const manifest2 = {
      name: "Home Profile",
      slug: "home",
      version: "2.1.0",
    };

    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };

    await writeProfile(
      "work",
      manifest1,
      { origin: "clawhub:acme/work", importedAt: new Date().toISOString() },
      env,
    );
    await writeProfile(
      "home",
      manifest2,
      { origin: "clawhub:acme/home", importedAt: new Date().toISOString() },
      env,
    );
    writeActiveProfile("work", env);

    const runtime = createRuntime();
    const result = await profileListCommand(runtime, { stateDir });

    expect(result.profiles).toHaveLength(2);

    const workProfile = result.profiles.find((p) => p.slug === "work");
    const homeProfile = result.profiles.find((p) => p.slug === "home");

    expect(workProfile?.active).toBe(true);
    expect(homeProfile?.active).toBe(false);

    // Active profile should have * marker in output
    const activeLines = runtime.logs.filter((l) => l.includes(" * "));
    expect(activeLines.length).toBeGreaterThan(0);
    expect(activeLines[0]).toContain("work");

    // Footer note should appear
    expect(runtime.logs.some((l) => l.includes("(* = active)"))).toBe(true);
  });

  it("returns valid JSON output when json flag is set", async () => {
    const manifest = {
      name: "Test Profile",
      slug: "test",
      version: "0.1.0",
    };
    const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
    await writeProfile(
      "test",
      manifest,
      { origin: "local", importedAt: new Date().toISOString() },
      env,
    );

    const runtime = createRuntime();
    await profileListCommand(runtime, { stateDir, json: true });

    expect(runtime.log).toHaveBeenCalledOnce();
    const rawOutput = (runtime.log as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    const parsed = JSON.parse(rawOutput) as { profiles: unknown[] };
    expect(parsed).toHaveProperty("profiles");
    expect(Array.isArray(parsed.profiles)).toBe(true);
    expect(parsed.profiles).toHaveLength(1);
  });
});
