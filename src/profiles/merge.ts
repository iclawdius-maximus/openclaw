import fs from "fs";
import path from "path";

export type MergeAction = "auto-apply" | "skip" | "conflict" | "added" | "deleted";

export type FileMergeResult = {
  file: string;
  action: MergeAction;
  result?: string; // final content (for auto-apply or conflict markers)
  conflictMarkers?: boolean;
};

export type MergeReport = {
  autoApplied: FileMergeResult[];
  skipped: FileMergeResult[];
  conflicts: FileMergeResult[];
  added: FileMergeResult[];
  deleted: FileMergeResult[];
};

/** Write git-style conflict markers combining yours and theirs content. */
export function writeConflictMarkers(yours: string, theirs: string): string {
  return `<<<<<<< YOURS\n${yours}\n=======\n${theirs}\n>>>>>>> THEIRS`;
}

/**
 * Merge a single file using three-way merge logic.
 *
 * BASE = file content at import time (.snapshot/)
 * THEIRS = newly fetched file from parent profile
 * YOURS = current local file (possibly user-edited)
 */
export function mergeFile(opts: {
  file: string;
  base: string | null; // null = file did not exist at import time
  theirs: string | null; // null = file deleted in parent
  yours: string | null; // null = file does not exist locally
}): FileMergeResult {
  const { file, base, theirs, yours } = opts;

  // base missing, yours missing → newly added by parent
  if (base === null && yours === null) {
    return { file, action: "added", result: theirs ?? undefined };
  }

  // base missing, yours present → both sides added (conflict)
  if (base === null && yours !== null) {
    const result = writeConflictMarkers(yours, theirs ?? "");
    return { file, action: "conflict", result, conflictMarkers: true };
  }

  // theirs missing → parent deleted this file
  if (theirs === null) {
    if (yours === base) {
      // you haven't changed it → safe to delete
      return { file, action: "deleted" };
    }
    // you changed a file the parent deleted → conflict
    const result = writeConflictMarkers(yours ?? "", "");
    return { file, action: "conflict", result, conflictMarkers: true };
  }

  // All three sides exist (base, theirs, yours)
  if (base === theirs) {
    // Parent unchanged → keep yours
    return { file, action: "skip" };
  }

  if (base === yours) {
    // You haven't changed it → auto-apply theirs
    return { file, action: "auto-apply", result: theirs };
  }

  // Both changed → conflict
  const result = writeConflictMarkers(yours ?? "", theirs);
  return { file, action: "conflict", result, conflictMarkers: true };
}

function readFileOrNull(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectFiles(...dirs: string[]): Set<string> {
  const files = new Set<string>();
  for (const dir of dirs) {
    try {
      collectFilesRecursive(dir, dir, files);
    } catch {
      // directory may not exist
    }
  }
  return files;
}

function collectFilesRecursive(rootDir: string, currentDir: string, files: Set<string>): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(rootDir, fullPath, files);
    } else {
      files.add(path.relative(rootDir, fullPath));
    }
  }
}

/**
 * Run merge across all files in a fetched bundle vs local profile workspace.
 *
 * snapshotDir = path to .snapshot/ dir
 * theirsDir   = path to fetched profile workspace/ dir
 * yoursDir    = path to local profile workspace/ dir
 * dryRun      = if true, compute results but do NOT write any files
 */
export async function mergeBundle(opts: {
  slug: string;
  snapshotDir: string;
  theirsDir: string;
  yoursDir: string;
  dryRun?: boolean;
}): Promise<MergeReport> {
  const { snapshotDir, theirsDir, yoursDir, dryRun = false } = opts;

  const allFiles = collectFiles(snapshotDir, theirsDir, yoursDir);

  const report: MergeReport = {
    autoApplied: [],
    skipped: [],
    conflicts: [],
    added: [],
    deleted: [],
  };

  for (const file of allFiles) {
    const base = readFileOrNull(path.join(snapshotDir, file));
    const theirs = readFileOrNull(path.join(theirsDir, file));
    const yours = readFileOrNull(path.join(yoursDir, file));

    const mergeResult = mergeFile({ file, base, theirs, yours });

    switch (mergeResult.action) {
      case "auto-apply":
        report.autoApplied.push(mergeResult);
        if (!dryRun && mergeResult.result !== undefined) {
          const destPath = path.join(yoursDir, file);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, mergeResult.result, "utf8");
        }
        break;
      case "skip":
        report.skipped.push(mergeResult);
        break;
      case "conflict":
        report.conflicts.push(mergeResult);
        if (!dryRun && mergeResult.result !== undefined) {
          const destPath = path.join(yoursDir, file);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, mergeResult.result, "utf8");
        }
        break;
      case "added":
        report.added.push(mergeResult);
        if (!dryRun && mergeResult.result !== undefined) {
          const destPath = path.join(yoursDir, file);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, mergeResult.result, "utf8");
        }
        break;
      case "deleted":
        report.deleted.push(mergeResult);
        if (!dryRun) {
          const destPath = path.join(yoursDir, file);
          try {
            fs.unlinkSync(destPath);
          } catch {
            // file may already be gone
          }
        }
        break;
    }
  }

  return report;
}
