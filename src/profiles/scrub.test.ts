import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import {
  scrubOpenClawConfig,
  scanWorkspaceFile,
  scanProfileBundle,
  ALWAYS_EXCLUDED_FILES,
  ALWAYS_EXCLUDED_PATTERNS,
} from "./scrub.js";

// Build fake token strings at runtime so no secret-like literals appear in
// the source blob (avoids GitHub push-protection false positives on test data).
const fakeGhpToken = ["ghp_", "abc123def456ghi789jkl012mno"].join("");
const fakeBearerPayload = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "abcdefghij"].join("");
const fakeSlackToken = ["xoxb-", "123456789012-123456789012-abcdefghijklmnopqrstu"].join("");
const fakeGhpToken2 = ["ghp_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"].join("");
const fakeSkToken = ["sk-", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"].join("");

describe("scrubOpenClawConfig", () => {
  it("strips env, auth, channels, and gateway keys", () => {
    const input = {
      env: { OPENAI_API_KEY: fakeSkToken },
      auth: { token: "mytoken" },
      "gateway.auth": { secret: "gw-secret" },
      channels: {
        slack: { botToken: fakeSlackToken, name: "my-slack" },
        discord: { token: "disc-token" },
      },
      plugins: { entries: [{ token: "plugin-tok" }] },
    };
    const result = scrubOpenClawConfig(input);
    expect(result).not.toHaveProperty("env");
    expect(result).not.toHaveProperty("auth");
    expect(result).not.toHaveProperty("gateway.auth");
    expect(result).not.toHaveProperty("channels");
    expect(result).not.toHaveProperty("plugins");
  });

  it("keeps models, agents, commands, hooks, and tools keys", () => {
    const input = {
      models: { default: "gpt-4" },
      agents: { list: [{ name: "helper" }] },
      commands: { custom: [] },
      hooks: { onMessage: "echo hi" },
      tools: { enabled: true },
      env: { SECRET_KEY: "should-be-stripped" },
    };
    const result = scrubOpenClawConfig(input);
    expect(result).toHaveProperty("models", input.models);
    expect(result).toHaveProperty("agents", input.agents);
    expect(result).toHaveProperty("commands", input.commands);
    expect(result).toHaveProperty("hooks", input.hooks);
    expect(result).toHaveProperty("tools", input.tools);
    expect(result).not.toHaveProperty("env");
  });

  it("keeps meta.lastTouchedVersion and strips other meta fields", () => {
    const input = {
      meta: {
        lastTouchedVersion: "2026.3.18",
        internalToken: "private",
      },
    };
    const result = scrubOpenClawConfig(input);
    expect(result).toHaveProperty("meta");
    const meta = result["meta"] as Record<string, unknown>;
    expect(meta).toHaveProperty("lastTouchedVersion", "2026.3.18");
    expect(meta).not.toHaveProperty("internalToken");
  });

  it("returns empty object for config with only secret keys", () => {
    const input = { env: { KEY: "val" }, auth: { token: "tok" } };
    expect(scrubOpenClawConfig(input)).toEqual({});
  });
});

describe("scanWorkspaceFile", () => {
  it("detects a ghp_ GitHub token and returns the correct line number", () => {
    const content = ["# config file", `token=${fakeGhpToken}`].join("\n");
    const violations = scanWorkspaceFile("workspace/config.md", content);
    expect(violations.length).toBeGreaterThan(0);
    const v = violations[0];
    expect(v.file).toBe("workspace/config.md");
    expect(v.line).toBe(2);
    expect(v.pattern).toBe("api-key-prefix");
    // snippet must not contain the full token
    expect(v.snippet).not.toContain(fakeGhpToken);
    expect(v.snippet).toContain("***");
  });

  it("detects a Bearer token", () => {
    const content = `Authorization: Bearer ${fakeBearerPayload}`;
    const violations = scanWorkspaceFile("notes.txt", content);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0].pattern).toBe("bearer-token");
    expect(violations[0].line).toBe(1);
    expect(violations[0].snippet).not.toContain(fakeBearerPayload);
  });

  it("returns empty array for clean content", () => {
    const content = [
      "# This is a clean markdown file",
      "name: my-workspace",
      "description: safe content here",
    ].join("\n");
    expect(scanWorkspaceFile("clean.md", content)).toEqual([]);
  });

  it("detects a Slack xoxb- token", () => {
    const content = `bot_token = ${fakeSlackToken}`;
    const violations = scanWorkspaceFile("slack-config.txt", content);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0].pattern).toBe("api-key-prefix");
  });
});

describe("scanProfileBundle", () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs) {
      await rm(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  async function makeTmpDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "scrub-test-"));
    tmpDirs.push(dir);
    return dir;
  }

  it("returns violations only from the dirty file, not the clean file", async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, "clean.md"), "# Clean workspace notes\nNothing secret here.\n");
    await writeFile(join(dir, "dirty.md"), `# Config\napi_key = ${fakeGhpToken2}\n`);

    const violations = await scanProfileBundle(dir);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((v) => v.file === "dirty.md")).toBe(true);
  });

  it("skips MEMORY.md and does not scan it", async () => {
    const dir = await makeTmpDir();
    // MEMORY.md contains a fake token — if scanned it would produce a violation
    await writeFile(join(dir, "MEMORY.md"), `## Memory\ntoken: ${fakeGhpToken2}\n`);
    await writeFile(join(dir, "notes.md"), "# Notes\nNothing here.\n");

    const violations = await scanProfileBundle(dir);
    expect(violations).toEqual([]);
  });

  it("skips USER.md", async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, "USER.md"), `token: ${fakeGhpToken2}\n`);

    const violations = await scanProfileBundle(dir);
    expect(violations).toEqual([]);
  });

  it("skips auth-profiles.json", async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, "auth-profiles.json"), JSON.stringify({ token: fakeGhpToken2 }));

    const violations = await scanProfileBundle(dir);
    expect(violations).toEqual([]);
  });

  it("skips files under credentials/", async () => {
    const dir = await makeTmpDir();
    await mkdir(join(dir, "credentials"));
    await writeFile(join(dir, "credentials", "api.json"), JSON.stringify({ key: fakeGhpToken2 }));

    const violations = await scanProfileBundle(dir);
    expect(violations).toEqual([]);
  });

  it("skips .env files", async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, ".env"), `OPENAI_API_KEY=${fakeSkToken}\n`);
    await writeFile(join(dir, ".env.local"), `OPENAI_API_KEY=${fakeSkToken}\n`);

    const violations = await scanProfileBundle(dir);
    expect(violations).toEqual([]);
  });

  it("returns empty array for an empty directory", async () => {
    const dir = await makeTmpDir();
    expect(await scanProfileBundle(dir)).toEqual([]);
  });
});

describe("exports", () => {
  it("exports ALWAYS_EXCLUDED_FILES with expected entries", () => {
    expect(ALWAYS_EXCLUDED_FILES).toContain("MEMORY.md");
    expect(ALWAYS_EXCLUDED_FILES).toContain("USER.md");
    expect(ALWAYS_EXCLUDED_FILES).toContain("auth-profiles.json");
  });

  it("exports ALWAYS_EXCLUDED_PATTERNS with expected entries", () => {
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain("identity/**");
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain("credentials/**");
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain("*.secret");
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain("*.key");
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain("*.pem");
    expect(ALWAYS_EXCLUDED_PATTERNS).toContain(".env*");
  });
});
