import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { RuntimeEnv } from "../../runtime.js";
import {
  parseRegistrySource,
  clithubFetch,
  clithubPublish,
  ClitHubError,
  CLITHUB_BASE_URL,
} from "./clithub.js";

// Minimal no-op runtime for tests
const noopRuntime: RuntimeEnv = {
  log: () => {},
  error: () => {},
  exit: () => {
    throw new Error("exit called");
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseRegistrySource", () => {
  it('parses "clawhub:author/name" as name + latest version', () => {
    const result = parseRegistrySource("clawhub:author/name");
    expect(result).toEqual({ name: "author/name", version: "latest" });
  });

  it('parses "clithub:author/name@1.2.0" with explicit version', () => {
    const result = parseRegistrySource("clithub:author/name@1.2.0");
    expect(result).toEqual({ name: "author/name", version: "1.2.0" });
  });

  it("returns null for an HTTPS URL", () => {
    expect(parseRegistrySource("https://example.com/p.tar.gz")).toBeNull();
  });

  it("returns null for a local path", () => {
    expect(parseRegistrySource("./local/path")).toBeNull();
  });

  it("returns null for an absolute path", () => {
    expect(parseRegistrySource("/tmp/myprofile")).toBeNull();
  });

  it('parses "clawhub:solo-name" (no slash) with latest version', () => {
    const result = parseRegistrySource("clawhub:solo-name");
    expect(result).toEqual({ name: "solo-name", version: "latest" });
  });

  it('parses "clithub:author/name@2026.1.0-beta.1" with prerelease version', () => {
    const result = parseRegistrySource("clithub:author/name@2026.1.0-beta.1");
    expect(result).toEqual({ name: "author/name", version: "2026.1.0-beta.1" });
  });
});

describe("clithubFetch", () => {
  it("throws ClitHubError with REGISTRY_UNAVAILABLE when registry is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-test-"));
    try {
      await expect(
        clithubFetch({ name: "author/test-profile", destDir: tmpDir }),
      ).rejects.toMatchObject({
        name: "ClitHubError",
        code: "REGISTRY_UNAVAILABLE",
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws ClitHubError with NOT_FOUND on HTTP 404", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-test-"));
    try {
      await expect(clithubFetch({ name: "author/missing", destDir: tmpDir })).rejects.toMatchObject(
        {
          name: "ClitHubError",
          code: "NOT_FOUND",
        },
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("uses the correct registry URL with default version", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", mockFetch);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-test-"));
    try {
      await clithubFetch({ name: "author/myprofile", destDir: tmpDir }).catch(() => {});
      expect(mockFetch).toHaveBeenCalledWith(
        `${CLITHUB_BASE_URL}/v1/profiles/author/myprofile/latest`,
        expect.any(Object),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("uses the correct registry URL with explicit version", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", mockFetch);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-test-"));
    try {
      await clithubFetch({
        name: "author/myprofile",
        version: "2.0.0",
        destDir: tmpDir,
      }).catch(() => {});
      expect(mockFetch).toHaveBeenCalledWith(
        `${CLITHUB_BASE_URL}/v1/profiles/author/myprofile/2.0.0`,
        expect.any(Object),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("clithubPublish", () => {
  it("dryRun: reads profile.json and returns result without making HTTP requests", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-pub-"));
    try {
      const profileJson = {
        name: "author/my-profile",
        version: "1.0.0",
        slug: "my-profile",
      };
      await fs.writeFile(path.join(tmpDir, "profile.json"), JSON.stringify(profileJson), "utf-8");

      const result = await clithubPublish(noopRuntime, {
        profilePath: tmpDir,
        dryRun: true,
      });

      expect(result).toEqual({
        name: "author/my-profile",
        version: "1.0.0",
        url: `${CLITHUB_BASE_URL}/v1/profiles/author/my-profile`,
        dryRun: true,
      });

      // No HTTP request should have been made in dry-run mode
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("dryRun: throws ClitHubError with INVALID_PROFILE when profile.json is missing", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-pub-"));
    try {
      await expect(
        clithubPublish(noopRuntime, { profilePath: tmpDir, dryRun: true }),
      ).rejects.toMatchObject({
        name: "ClitHubError",
        code: "INVALID_PROFILE",
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("dryRun: throws ClitHubError with INVALID_PROFILE when profile.json lacks name/version", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-pub-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "profile.json"),
        JSON.stringify({ slug: "no-name-or-version" }),
        "utf-8",
      );
      await expect(
        clithubPublish(noopRuntime, { profilePath: tmpDir, dryRun: true }),
      ).rejects.toMatchObject({
        name: "ClitHubError",
        code: "INVALID_PROFILE",
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("non-dryRun: throws ClitHubError with NO_TOKEN when no token available", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "clithub-pub-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "profile.json"),
        JSON.stringify({ name: "author/p", version: "1.0.0" }),
        "utf-8",
      );

      // Ensure no token in env
      const origToken = process.env["CLITHUB_TOKEN"];
      delete process.env["CLITHUB_TOKEN"];
      try {
        await expect(
          clithubPublish(noopRuntime, {
            profilePath: tmpDir,
            dryRun: false,
          }),
        ).rejects.toMatchObject({
          name: "ClitHubError",
          code: "NO_TOKEN",
        });
      } finally {
        if (origToken !== undefined) {
          process.env["CLITHUB_TOKEN"] = origToken;
        }
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("ClitHubError", () => {
  it("sets name, message, and code correctly", () => {
    const err = new ClitHubError("something went wrong", "SOME_CODE");
    expect(err.name).toBe("ClitHubError");
    expect(err.message).toBe("something went wrong");
    expect(err.code).toBe("SOME_CODE");
    expect(err instanceof Error).toBe(true);
    expect(err instanceof ClitHubError).toBe(true);
  });
});
