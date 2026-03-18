import { describe, it, expect, vi, beforeEach } from "vitest";
import type { RuntimeEnv } from "../runtime.js";
import type { Profile } from "./storage.js";

// --- module mocks (hoisted before imports) ---

const listProfilesMock = vi.hoisted(() => vi.fn<() => Promise<Profile[]>>());
const profileSyncCommandMock = vi.hoisted(() => vi.fn());

vi.mock("./storage.js", () => ({
  listProfiles: listProfilesMock,
  resolveProfileDir: vi.fn((slug: string) => `/profiles/${slug}`),
}));

vi.mock("../commands/profile/sync.js", () => ({
  profileSyncCommand: profileSyncCommandMock,
}));

import {
  parseAutoSyncInterval,
  isProfileDueForSync,
  runAutoSyncCheck,
  formatAutoSyncMessage,
  type AutoSyncCheckResult,
} from "./autoSync.js";

// --- helpers ---

function makeProfile(overrides: Partial<Profile["meta"]> = {}): Profile {
  const slug = overrides.slug ?? "test-profile";
  return {
    manifest: {
      name: "Test Profile",
      slug,
      version: "1.0.0",
    },
    meta: {
      slug,
      origin: "file:/test",
      version: "1.0.0",
      importedAt: new Date().toISOString(),
      autoSync: { enabled: true, interval: "daily" },
      ...overrides,
    },
  };
}

function makeRuntime(): RuntimeEnv {
  return { log: vi.fn(), error: vi.fn(), exit: vi.fn() } satisfies RuntimeEnv;
}

const DAY_MS = 86_400_000;

// --- parseAutoSyncInterval ---

describe("parseAutoSyncInterval", () => {
  it('parses "daily" as 86400000 ms', () => {
    expect(parseAutoSyncInterval("daily")).toBe(DAY_MS);
  });

  it('parses "weekly" as 604800000 ms', () => {
    expect(parseAutoSyncInterval("weekly")).toBe(7 * DAY_MS);
  });

  it('parses "monthly" as 30 days in ms', () => {
    expect(parseAutoSyncInterval("monthly")).toBe(30 * DAY_MS);
  });

  it("parses a numeric string as milliseconds", () => {
    expect(parseAutoSyncInterval("3600000")).toBe(3_600_000);
  });

  it("throws on an unknown string", () => {
    expect(() => parseAutoSyncInterval("hourly")).toThrow(/Unknown autoSync interval/);
  });
});

// --- isProfileDueForSync ---

describe("isProfileDueForSync", () => {
  it("returns true when the profile has never been synced", () => {
    const profile = makeProfile({ lastSynced: undefined });
    expect(isProfileDueForSync(profile)).toBe(true);
  });

  it("returns false when synced 1 hour ago and interval is daily", () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const lastSynced = new Date(now.getTime() - 60 * 60 * 1000).toISOString(); // 1 h ago
    const profile = makeProfile({ lastSynced, autoSync: { enabled: true, interval: "daily" } });
    expect(isProfileDueForSync(profile, now)).toBe(false);
  });

  it("returns true when synced 2 days ago and interval is daily", () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const lastSynced = new Date(now.getTime() - 2 * DAY_MS).toISOString(); // 2 days ago
    const profile = makeProfile({ lastSynced, autoSync: { enabled: true, interval: "daily" } });
    expect(isProfileDueForSync(profile, now)).toBe(true);
  });

  it("returns false when autoSync.enabled is false", () => {
    const profile = makeProfile({ autoSync: { enabled: false, interval: "daily" } });
    expect(isProfileDueForSync(profile)).toBe(false);
  });

  it("returns false when autoSync is absent", () => {
    const profile = makeProfile({ autoSync: undefined });
    expect(isProfileDueForSync(profile)).toBe(false);
  });

  it("returns false when profile is pinned even if past the interval", () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const lastSynced = new Date(now.getTime() - 2 * DAY_MS).toISOString();
    const profile = makeProfile({
      pinned: true,
      lastSynced,
      autoSync: { enabled: true, interval: "daily" },
    });
    expect(isProfileDueForSync(profile, now)).toBe(false);
  });
});

// --- runAutoSyncCheck ---

describe("runAutoSyncCheck", () => {
  beforeEach(() => {
    listProfilesMock.mockReset();
    profileSyncCommandMock.mockReset();
    profileSyncCommandMock.mockResolvedValue({ slug: "any", ok: true });
  });

  it("calls profileSyncCommand for a profile that is due", async () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const lastSynced = new Date(now.getTime() - 2 * DAY_MS).toISOString();
    const profile = makeProfile({ slug: "due-profile", lastSynced });
    listProfilesMock.mockResolvedValue([profile]);

    const result = await runAutoSyncCheck(makeRuntime(), { now });

    expect(profileSyncCommandMock).toHaveBeenCalledOnce();
    expect(profileSyncCommandMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ slug: "due-profile", auto: true }),
    );
    expect(result.synced).toEqual(["due-profile"]);
    expect(result.failed).toHaveLength(0);
    expect(result.checked).toBe(1);
  });

  it("skips a profile that is not yet due", async () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const lastSynced = new Date(now.getTime() - 60 * 60 * 1000).toISOString(); // 1 h ago
    const profile = makeProfile({ slug: "fresh-profile", lastSynced });
    listProfilesMock.mockResolvedValue([profile]);

    const result = await runAutoSyncCheck(makeRuntime(), { now });

    expect(profileSyncCommandMock).not.toHaveBeenCalled();
    expect(result.skipped).toEqual(["fresh-profile"]);
    expect(result.synced).toHaveLength(0);
  });

  it("adds a profile to failed[] when profileSyncCommand throws, and continues with others", async () => {
    const now = new Date("2026-03-18T12:00:00Z");
    const old = new Date(now.getTime() - 2 * DAY_MS).toISOString();

    const failing = makeProfile({ slug: "fails", lastSynced: old });
    const succeeding = makeProfile({ slug: "works", lastSynced: old });
    listProfilesMock.mockResolvedValue([failing, succeeding]);

    profileSyncCommandMock
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce({ slug: "works", ok: true });

    const result = await runAutoSyncCheck(makeRuntime(), { now });

    expect(result.failed).toEqual(["fails"]);
    expect(result.synced).toEqual(["works"]);
    expect(result.checked).toBe(2);
  });

  it("returns an empty result when there are no profiles", async () => {
    listProfilesMock.mockResolvedValue([]);
    const result = await runAutoSyncCheck(makeRuntime());
    expect(result.checked).toBe(0);
    expect(result.synced).toHaveLength(0);
    expect(result.skipped).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
  });
});

// --- formatAutoSyncMessage ---

describe("formatAutoSyncMessage", () => {
  function makeResult(overrides: Partial<AutoSyncCheckResult> = {}): AutoSyncCheckResult {
    return {
      checked: 0,
      synced: [],
      skipped: [],
      failed: [],
      messages: [],
      ...overrides,
    };
  }

  it("returns null when nothing was synced", () => {
    expect(formatAutoSyncMessage(makeResult())).toBeNull();
  });

  it("returns a non-null message when 2 profiles were synced", () => {
    const result = makeResult({ synced: ["profile-a", "profile-b"] });
    const msg = formatAutoSyncMessage(result);
    expect(msg).not.toBeNull();
    expect(msg).toContain("2");
    expect(msg).toContain("profile-a");
    expect(msg).toContain("profile-b");
  });

  it("uses singular 'profile' when exactly 1 was synced", () => {
    const result = makeResult({ synced: ["solo"] });
    const msg = formatAutoSyncMessage(result);
    expect(msg).toMatch(/1 profile\b/);
  });
});
