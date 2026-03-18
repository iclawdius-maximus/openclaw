import fs from "node:fs/promises";
import path from "node:path";
import * as tar from "tar";
import type { RuntimeEnv } from "../../runtime.js";

// Registry base URL
export const CLITHUB_BASE_URL = "https://registry.clithub.com";

export type ClitHubPublishOptions = {
  profilePath: string; // path to .ocprofile dir or .tar.gz
  token?: string; // auth token (reads CLITHUB_TOKEN env var if not provided)
  dryRun?: boolean;
};

export type ClitHubPublishResult = {
  name: string;
  version: string;
  url: string;
  dryRun: boolean;
};

export type ClitHubFetchOptions = {
  name: string; // "author/profile-name"
  version?: string; // default: "latest"
  token?: string; // for private profiles
  destDir: string; // where to extract
};

export type ClitHubFetchResult = {
  name: string;
  version: string;
  destDir: string;
};

export type ClitHubSearchOptions = {
  query: string;
  tag?: string;
  limit?: number;
};

export type ClitHubSearchResult = {
  results: Array<{
    name: string;
    version: string;
    description: string;
    author: string;
    tags: string[];
    downloads: number;
  }>;
};

// Custom error class
export class ClitHubError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "ClitHubError";
  }
}

// Parse a clawhub/clithub source string: "clawhub:<name>[@version]" or "clithub:<name>[@version]"
// Returns { name, version } or null if not a registry source
export function parseRegistrySource(source: string): { name: string; version: string } | null {
  const match = source.match(/^(?:clawhub|clithub):([^@]+)(?:@(.+))?$/);
  if (!match) {
    return null;
  }
  return {
    name: match[1],
    version: match[2] ?? "latest",
  };
}

// Fetch a profile from ClitHub registry to destDir
// Makes GET request to CLITHUB_BASE_URL/v1/profiles/<name>/<version>
// Downloads the .tar.gz and extracts to destDir
// Throws ClitHubError with helpful message if registry unreachable (not yet live)
export async function clithubFetch(opts: ClitHubFetchOptions): Promise<ClitHubFetchResult> {
  const version = opts.version ?? "latest";
  const url = `${CLITHUB_BASE_URL}/v1/profiles/${opts.name}/${version}`;

  let response: Response;
  try {
    const headers: Record<string, string> = {};
    if (opts.token) {
      headers["Authorization"] = `Bearer ${opts.token}`;
    }
    response = await fetch(url, { headers });
  } catch (err) {
    // Network-level failure: registry likely not live yet
    const hint = err instanceof TypeError ? " The ClitHub registry may not be live yet." : "";
    throw new ClitHubError(
      `ClitHub registry is not reachable (${url}).${hint}`,
      "REGISTRY_UNAVAILABLE",
    );
  }

  if (!response.ok) {
    throw new ClitHubError(
      `Failed to fetch profile ${opts.name}@${version}: HTTP ${response.status}`,
      response.status === 404 ? "NOT_FOUND" : "FETCH_FAILED",
    );
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const tmpFile = path.join(opts.destDir, `_clithub-download.tar.gz`);

  await fs.mkdir(opts.destDir, { recursive: true });
  await fs.writeFile(tmpFile, buffer);

  await tar.x({ file: tmpFile, cwd: opts.destDir, gzip: true });
  await fs.rm(tmpFile);

  return { name: opts.name, version, destDir: opts.destDir };
}

// Publish a profile to ClitHub registry
// Reads profile.json for name/version, POSTs the bundle
// dryRun: validate and show what would be published without actually publishing
export async function clithubPublish(
  runtime: RuntimeEnv,
  opts: ClitHubPublishOptions,
): Promise<ClitHubPublishResult> {
  const profileJsonPath = path.join(opts.profilePath, "profile.json");
  let manifest: { name: string; version: string };
  try {
    manifest = JSON.parse(await fs.readFile(profileJsonPath, "utf-8")) as {
      name: string;
      version: string;
    };
  } catch {
    throw new ClitHubError(`Could not read profile.json at ${profileJsonPath}`, "INVALID_PROFILE");
  }

  const { name, version } = manifest;
  if (!name || !version) {
    throw new ClitHubError("profile.json must contain name and version fields", "INVALID_PROFILE");
  }

  const url = `${CLITHUB_BASE_URL}/v1/profiles/${name}`;

  if (opts.dryRun) {
    runtime.log(`[dry-run] Would publish ${name}@${version} to ${url}`);
    return { name, version, url, dryRun: true };
  }

  const token = opts.token ?? process.env["CLITHUB_TOKEN"];
  if (!token) {
    throw new ClitHubError(
      "No auth token provided. Set CLITHUB_TOKEN env var or pass --token.",
      "NO_TOKEN",
    );
  }

  // Bundle the profile directory into a tar.gz for upload
  const tmpBundle = path.join(opts.profilePath, `_clithub-publish.tar.gz`);
  try {
    await tar.c({ file: tmpBundle, gzip: true, cwd: opts.profilePath, portable: true }, ["."]);

    const bundleData = await fs.readFile(tmpBundle);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/gzip",
        },
        body: bundleData,
      });
    } catch (err) {
      const hint = err instanceof TypeError ? " The ClitHub registry may not be live yet." : "";
      throw new ClitHubError(
        `ClitHub registry is not reachable (${url}).${hint}`,
        "REGISTRY_UNAVAILABLE",
      );
    }

    if (!response.ok) {
      throw new ClitHubError(
        `Publish failed for ${name}@${version}: HTTP ${response.status}`,
        "PUBLISH_FAILED",
      );
    }
  } finally {
    await fs.rm(tmpBundle).catch(() => {});
  }

  runtime.log(`Published ${name}@${version} to ${url}`);
  return { name, version, url, dryRun: false };
}

// Search ClitHub for profiles
export async function clithubSearch(opts: ClitHubSearchOptions): Promise<ClitHubSearchResult> {
  const params = new URLSearchParams({ q: opts.query });
  if (opts.tag) {
    params.set("tag", opts.tag);
  }
  if (opts.limit !== undefined) {
    params.set("limit", String(opts.limit));
  }

  const url = `${CLITHUB_BASE_URL}/v1/profiles/search?${params}`;

  let response: Response;
  try {
    response = await fetch(url);
  } catch (err) {
    const hint = err instanceof TypeError ? " The ClitHub registry may not be live yet." : "";
    throw new ClitHubError(
      `ClitHub registry is not reachable (${url}).${hint}`,
      "REGISTRY_UNAVAILABLE",
    );
  }

  if (!response.ok) {
    throw new ClitHubError(`Search failed: HTTP ${response.status}`, "SEARCH_FAILED");
  }

  return (await response.json()) as ClitHubSearchResult;
}
