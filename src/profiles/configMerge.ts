export type ApplyPartialConfigOpts = {
  configPath: string;
  partialConfigPath: string;
  dryRun?: boolean;
};

export async function applyPartialConfig(_opts: ApplyPartialConfigOpts): Promise<void> {
  throw new Error("Not implemented: wave 1 stub");
}
