/**
 * Wave 1 stub — partial config apply/revert for portable profiles.
 * Real implementation lives in the profiles Wave 1 task.
 */

export type ApplyPartialConfigOpts = {
  slug: string;
  profileDir: string;
  configPath?: string;
};

export type RevertPartialConfigOpts = {
  slug: string;
  configPath?: string;
};

/**
 * Merges `<profileDir>/openclaw.partial.json` into the live openclaw config.
 * Returns the list of config keys that were applied.
 */
export async function applyPartialConfig(_opts: ApplyPartialConfigOpts): Promise<string[]> {
  // Stub — Wave 1 will provide the real implementation.
  return [];
}

/**
 * Reverts config keys that were applied from the given profile's partial config.
 */
export async function revertPartialConfig(_opts: RevertPartialConfigOpts): Promise<void> {
  // Stub — Wave 1 will provide the real implementation.
}
