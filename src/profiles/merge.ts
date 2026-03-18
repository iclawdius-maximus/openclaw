export type MergeAction = "auto-apply" | "skip" | "conflict" | "delete";

export type FileMergeResult = {
  file: string;
  action: MergeAction;
  /** Present for auto-apply actions */
  content?: string;
};

export type MergeReport = {
  results: FileMergeResult[];
};

export type MergeBundleOpts = {
  snapshotDir: string;
  theirsDir: string;
  yoursDir: string;
  dryRun?: boolean;
};

export async function mergeBundle(_opts: MergeBundleOpts): Promise<MergeReport> {
  throw new Error("Not implemented: wave 1 stub");
}
