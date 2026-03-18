import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeEnv } from "../../runtime.js";
import type { ScrubDeps } from "./export.js";
import { profileExportCommand } from "./export.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ocprofile-test-"));
}

function makeRuntime(): RuntimeEnv {
  return {
    log: () => {},
    error: () => {},
    exit: (code) => {
      throw new Error(`exit ${code}`);
    },
  };
}

/** Minimal scrub deps — keys listed in ALWAYS_EXCLUDED_FILES/PATTERNS drive real filtering. */
function makeScrubDeps(overrides: Partial<ScrubDeps> = {}): ScrubDeps {
  return {
    scrubOpenClawConfig(config) {
      const STRIP = new Set(["auth", "credentials", "env", "gateway", "token", "secret"]);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(config)) {
        if (!STRIP.has(k)) {
          out[k] = v;
        }
      }
      return out;
    },
    scanWorkspaceFile(_filePath, content) {
      const SECRET_RE = /(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S+/gi;
      const violations: ReturnType<ScrubDeps["scanWorkspaceFile"]> = [];
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i]?.match(SECRET_RE);
        if (m) {
          for (const match of m) {
            violations.push({ file: _filePath, line: i + 1, pattern: "secret", match });
          }
        }
      }
      return violations;
    },
    async scanProfileBundle() {
      return [];
    },
    ALWAYS_EXCLUDED_FILES: ["MEMORY.md", "USER.md", "auth-profiles.json"],
    ALWAYS_EXCLUDED_PATTERNS: [
      "identity/**",
      "credentials/**",
      "*.secret",
      "*.key",
      "*.pem",
      ".env*",
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let tmpDir: string;
let workspaceDir: string;
let configPath: string;
let outputBase: string;

beforeEach(() => {
  tmpDir = makeTempDir();
  workspaceDir = path.join(tmpDir, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });
  configPath = path.join(tmpDir, "openclaw.json");
  outputBase = path.join(tmpDir, "out");
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("profileExportCommand", () => {
  it("exports a clean workspace and produces profile.json + openclaw.partial.json", async () => {
    // Write a safe workspace file
    fs.writeFileSync(path.join(workspaceDir, "notes.md"), "# My notes\nHello world");

    // Write a config with both safe and secret keys
    const config = { ui: { theme: "dark" }, auth: { token: "sekret" }, channels: { discord: {} } };
    fs.writeFileSync(configPath, JSON.stringify(config));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/my-profile",
        output: outputBase,
        workspaceDir,
        configPath,
      },
      makeScrubDeps(),
    );

    expect(result.outputPath).toBe(outputBase);
    expect(fs.existsSync(path.join(outputBase, "profile.json"))).toBe(true);
    expect(fs.existsSync(path.join(outputBase, "openclaw.partial.json"))).toBe(true);
    expect(result.filesIncluded).toContain("profile.json");
    expect(result.filesIncluded).toContain("openclaw.partial.json");
    expect(result.filesIncluded).toContain("notes.md");
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  it("profile.json manifest has correct fields", async () => {
    fs.writeFileSync(configPath, JSON.stringify({}));

    await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/my-profile",
        version: "2.0.0",
        output: outputBase,
        workspaceDir,
        configPath,
      },
      makeScrubDeps(),
    );

    const manifest = JSON.parse(
      fs.readFileSync(path.join(outputBase, "profile.json"), "utf8"),
    ) as Record<string, unknown>;

    expect(manifest.name).toBe("alice/my-profile");
    expect(manifest.slug).toBe("alice-my-profile");
    expect(manifest.version).toBe("2.0.0");
    expect(manifest.author).toBe("alice");
    expect(manifest.openclaw).toBe(">=2026.3.8");
  });

  it("openclaw.partial.json has no env/auth/gateway/secret keys", async () => {
    const config = {
      ui: { theme: "dark" },
      channels: { slack: { teamId: "T123" } },
      auth: { token: "supersecret" },
      credentials: { apiKey: "key123" },
      env: { PATH: "/usr/bin" },
      gateway: { port: 18789 },
      secret: "toplevel-secret",
    };
    fs.writeFileSync(configPath, JSON.stringify(config));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "bob/work",
        output: outputBase,
        workspaceDir,
        configPath,
      },
      makeScrubDeps(),
    );

    const partial = JSON.parse(
      fs.readFileSync(path.join(outputBase, "openclaw.partial.json"), "utf8"),
    ) as Record<string, unknown>;

    expect(partial).toHaveProperty("ui");
    expect(partial).toHaveProperty("channels");
    expect(partial).not.toHaveProperty("auth");
    expect(partial).not.toHaveProperty("credentials");
    expect(partial).not.toHaveProperty("env");
    expect(partial).not.toHaveProperty("gateway");
    expect(partial).not.toHaveProperty("secret");

    expect(result.keysStripped).toEqual(
      expect.arrayContaining(["auth", "credentials", "env", "gateway", "secret"]),
    );
  });

  it("throws without --force when a workspace file contains secrets", async () => {
    fs.writeFileSync(
      path.join(workspaceDir, "config.txt"),
      "some_settings=fine\napi_key=sk-supersecret123\n",
    );
    fs.writeFileSync(configPath, JSON.stringify({}));

    await expect(
      profileExportCommand(
        makeRuntime(),
        { name: "alice/leaked", output: outputBase, workspaceDir, configPath },
        makeScrubDeps(),
      ),
    ).rejects.toThrow(/Secret scan found violations/);
  });

  it("warns but succeeds with --force when workspace file contains secrets", async () => {
    fs.writeFileSync(path.join(workspaceDir, "config.txt"), "api_key=sk-supersecret123\n");
    fs.writeFileSync(configPath, JSON.stringify({}));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/force-export",
        output: outputBase,
        workspaceDir,
        configPath,
        force: true,
      },
      makeScrubDeps(),
    );

    expect(result.warnings.some((w) => /violation/i.test(w))).toBe(true);
    expect(fs.existsSync(path.join(outputBase, "profile.json"))).toBe(true);
  });

  it("does NOT include MEMORY.md by default", async () => {
    fs.writeFileSync(path.join(workspaceDir, "MEMORY.md"), "# Memory\nPersonal stuff");
    fs.writeFileSync(path.join(workspaceDir, "notes.md"), "safe");
    fs.writeFileSync(configPath, JSON.stringify({}));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/no-memory",
        output: outputBase,
        workspaceDir,
        configPath,
        includeMemory: false,
      },
      makeScrubDeps(),
    );

    expect(result.filesIncluded).not.toContain("MEMORY.md");
    expect(fs.existsSync(path.join(outputBase, "MEMORY.md"))).toBe(false);
  });

  it("includes MEMORY.md and adds a warning when includeMemory=true", async () => {
    fs.writeFileSync(path.join(workspaceDir, "MEMORY.md"), "# Memory\nPersonal stuff");
    fs.writeFileSync(configPath, JSON.stringify({}));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/with-memory",
        output: outputBase,
        workspaceDir,
        configPath,
        includeMemory: true,
      },
      makeScrubDeps(),
    );

    expect(result.filesIncluded).toContain("MEMORY.md");
    expect(fs.existsSync(path.join(outputBase, "MEMORY.md"))).toBe(true);
    expect(result.warnings.some((w) => /MEMORY\.md/i.test(w))).toBe(true);
  });

  it("skips files matching ALWAYS_EXCLUDED_PATTERNS", async () => {
    fs.mkdirSync(path.join(workspaceDir, "credentials"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "credentials", "creds.json"), "{}");
    fs.writeFileSync(path.join(workspaceDir, "id_rsa.key"), "key-data");
    fs.writeFileSync(path.join(workspaceDir, "cert.pem"), "pem-data");
    fs.writeFileSync(path.join(workspaceDir, ".env"), "SECRET=foo");
    fs.writeFileSync(path.join(workspaceDir, "readme.md"), "safe");
    fs.writeFileSync(configPath, JSON.stringify({}));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/patterns",
        output: outputBase,
        workspaceDir,
        configPath,
        force: true, // .env content might match patterns
      },
      makeScrubDeps(),
    );

    expect(result.filesIncluded).not.toContain("credentials/creds.json");
    expect(result.filesIncluded).not.toContain("id_rsa.key");
    expect(result.filesIncluded).not.toContain("cert.pem");
    expect(result.filesIncluded).not.toContain(".env");
    expect(result.filesIncluded).toContain("readme.md");
  });

  it("format=tar produces a .tar.gz file and removes the staging directory", async () => {
    fs.writeFileSync(path.join(workspaceDir, "hello.md"), "hi");
    fs.writeFileSync(configPath, JSON.stringify({ ui: { theme: "light" } }));

    const result = await profileExportCommand(
      makeRuntime(),
      {
        name: "alice/tarball",
        output: outputBase,
        format: "tar",
        workspaceDir,
        configPath,
      },
      makeScrubDeps(),
    );

    expect(result.outputPath).toBe(`${outputBase}.tar.gz`);
    expect(fs.existsSync(`${outputBase}.tar.gz`)).toBe(true);
    // Staging directory must be cleaned up
    expect(fs.existsSync(outputBase)).toBe(false);
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  it("uses default version 1.0.0 when not specified", async () => {
    fs.writeFileSync(configPath, JSON.stringify({}));

    await profileExportCommand(
      makeRuntime(),
      { name: "alice/default-ver", output: outputBase, workspaceDir, configPath },
      makeScrubDeps(),
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(outputBase, "profile.json"), "utf8")) as {
      version: string;
    };
    expect(manifest.version).toBe("1.0.0");
  });

  it("slug replaces slashes and spaces with hyphens and lowercases", async () => {
    fs.writeFileSync(configPath, JSON.stringify({}));

    await profileExportCommand(
      makeRuntime(),
      { name: "Alice Bob/My Cool Profile", output: outputBase, workspaceDir, configPath },
      makeScrubDeps(),
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(outputBase, "profile.json"), "utf8")) as {
      slug: string;
    };
    expect(manifest.slug).toBe("alice-bob-my-cool-profile");
  });
});
