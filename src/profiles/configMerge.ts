export type ApplyPartialConfigOpts = {
  /** Path to the openclaw.partial.json file inside the profile dir. */
  partialConfigPath: string;
  /** Path to the active openclaw.json to merge into. */
  configPath?: string;
};

export type ApplyPartialConfigResult = {
  applied: string[];
  skipped: string[];
};

/**
 * Merge keys from a profile's openclaw.partial.json into the active config.
 * Wave 1 stub — full implementation ships with the config-merge module.
 */
export async function applyPartialConfig(
  _opts: ApplyPartialConfigOpts,
): Promise<ApplyPartialConfigResult> {
  return { applied: [], skipped: [] };
}
