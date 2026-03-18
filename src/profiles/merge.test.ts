import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeBundle, mergeFile, writeConflictMarkers } from "./merge.js";

describe("writeConflictMarkers", () => {
  it("produces git-style conflict markers", () => {
    const result = writeConflictMarkers("mine", "theirs");
    expect(result).toBe("<<<<<<< YOURS\nmine\n=======\ntheirs\n>>>>>>> THEIRS");
  });
});

describe("mergeFile", () => {
  it("base==theirs, yours!=base → skip (yours preserved)", () => {
    const result = mergeFile({
      file: "a.txt",
      base: "original",
      theirs: "original",
      yours: "edited",
    });
    expect(result.action).toBe("skip");
    expect(result.result).toBeUndefined();
  });

  it("base==yours, theirs!=base → auto-apply (theirs applied)", () => {
    const result = mergeFile({
      file: "a.txt",
      base: "original",
      theirs: "updated",
      yours: "original",
    });
    expect(result.action).toBe("auto-apply");
    expect(result.result).toBe("updated");
  });

  it("base!=theirs, base!=yours → conflict markers written", () => {
    const result = mergeFile({
      file: "a.txt",
      base: "original",
      theirs: "their edit",
      yours: "my edit",
    });
    expect(result.action).toBe("conflict");
    expect(result.conflictMarkers).toBe(true);
    expect(result.result).toContain("<<<<<<< YOURS");
    expect(result.result).toContain("my edit");
    expect(result.result).toContain("=======");
    expect(result.result).toContain("their edit");
    expect(result.result).toContain(">>>>>>> THEIRS");
  });

  it("base=null, yours=null → added (theirs)", () => {
    const result = mergeFile({ file: "new.txt", base: null, theirs: "new content", yours: null });
    expect(result.action).toBe("added");
    expect(result.result).toBe("new content");
  });

  it("base=null, yours present → conflict (both added)", () => {
    const result = mergeFile({
      file: "new.txt",
      base: null,
      theirs: "their version",
      yours: "my version",
    });
    expect(result.action).toBe("conflict");
    expect(result.conflictMarkers).toBe(true);
    expect(result.result).toContain("<<<<<<< YOURS");
    expect(result.result).toContain("my version");
    expect(result.result).toContain("their version");
  });

  it("theirs=null, yours==base → deleted", () => {
    const result = mergeFile({ file: "gone.txt", base: "content", theirs: null, yours: "content" });
    expect(result.action).toBe("deleted");
    expect(result.result).toBeUndefined();
  });

  it("theirs=null, yours!=base → conflict (you changed a deleted file)", () => {
    const result = mergeFile({
      file: "gone.txt",
      base: "original",
      theirs: null,
      yours: "modified",
    });
    expect(result.action).toBe("conflict");
    expect(result.conflictMarkers).toBe(true);
    expect(result.result).toContain("<<<<<<< YOURS");
    expect(result.result).toContain("modified");
  });

  it("all equal → skip", () => {
    const result = mergeFile({ file: "same.txt", base: "x", theirs: "x", yours: "x" });
    // base==theirs, so skip regardless of yours
    expect(result.action).toBe("skip");
  });
});

describe("mergeBundle", () => {
  let tmpDir: string;
  let snapshotDir: string;
  let theirsDir: string;
  let yoursDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-bundle-test-"));
    snapshotDir = path.join(tmpDir, "snapshot");
    theirsDir = path.join(tmpDir, "theirs");
    yoursDir = path.join(tmpDir, "yours");
    fs.mkdirSync(snapshotDir, { recursive: true });
    fs.mkdirSync(theirsDir, { recursive: true });
    fs.mkdirSync(yoursDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(dir: string, name: string, content: string): void {
    fs.writeFileSync(path.join(dir, name), content, "utf8");
  }

  function readFile(dir: string, name: string): string {
    return fs.readFileSync(path.join(dir, name), "utf8");
  }

  it("mix of auto-apply and skip files → correct report", async () => {
    // auto-apply: base==yours, theirs changed
    writeFile(snapshotDir, "auto.txt", "base");
    writeFile(theirsDir, "auto.txt", "updated");
    writeFile(yoursDir, "auto.txt", "base");

    // skip: base==theirs, yours changed
    writeFile(snapshotDir, "skip.txt", "base");
    writeFile(theirsDir, "skip.txt", "base");
    writeFile(yoursDir, "skip.txt", "user-edited");

    const report = await mergeBundle({ slug: "test", snapshotDir, theirsDir, yoursDir });

    expect(report.autoApplied).toHaveLength(1);
    expect(report.autoApplied[0].file).toBe("auto.txt");
    expect(report.skipped).toHaveLength(1);
    expect(report.skipped[0].file).toBe("skip.txt");
    expect(report.conflicts).toHaveLength(0);

    // auto-apply should have written the file
    expect(readFile(yoursDir, "auto.txt")).toBe("updated");
    // skip should leave yours unchanged
    expect(readFile(yoursDir, "skip.txt")).toBe("user-edited");
  });

  it("dryRun=true → no files written, report still accurate", async () => {
    writeFile(snapshotDir, "auto.txt", "base");
    writeFile(theirsDir, "auto.txt", "updated");
    writeFile(yoursDir, "auto.txt", "base");

    const report = await mergeBundle({
      slug: "test",
      snapshotDir,
      theirsDir,
      yoursDir,
      dryRun: true,
    });

    expect(report.autoApplied).toHaveLength(1);
    expect(report.autoApplied[0].result).toBe("updated");

    // File on disk should NOT have been modified
    expect(readFile(yoursDir, "auto.txt")).toBe("base");
  });

  it("added file → written to yours dir", async () => {
    // new file only in theirs (base and yours both missing)
    writeFile(theirsDir, "new.txt", "brand new");

    const report = await mergeBundle({ slug: "test", snapshotDir, theirsDir, yoursDir });

    expect(report.added).toHaveLength(1);
    expect(report.added[0].file).toBe("new.txt");
    expect(readFile(yoursDir, "new.txt")).toBe("brand new");
  });

  it("deleted file → removed from yours dir", async () => {
    writeFile(snapshotDir, "old.txt", "content");
    writeFile(yoursDir, "old.txt", "content");
    // theirs does NOT have the file

    const report = await mergeBundle({ slug: "test", snapshotDir, theirsDir, yoursDir });

    expect(report.deleted).toHaveLength(1);
    expect(fs.existsSync(path.join(yoursDir, "old.txt"))).toBe(false);
  });

  it("conflict → conflict markers written to yours dir", async () => {
    writeFile(snapshotDir, "conflict.txt", "base");
    writeFile(theirsDir, "conflict.txt", "their edit");
    writeFile(yoursDir, "conflict.txt", "my edit");

    const report = await mergeBundle({ slug: "test", snapshotDir, theirsDir, yoursDir });

    expect(report.conflicts).toHaveLength(1);
    const onDisk = readFile(yoursDir, "conflict.txt");
    expect(onDisk).toContain("<<<<<<< YOURS");
    expect(onDisk).toContain("my edit");
    expect(onDisk).toContain("their edit");
  });
});
