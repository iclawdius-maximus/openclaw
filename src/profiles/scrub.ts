import fs from "node:fs/promises";
import path from "node:path";

export type ScrubViolation = {
  file: string;
  reason: string;
};

/** Specific filenames that must never be included in a profile bundle. */
export const ALWAYS_EXCLUDED_FILES: readonly string[] = [".DS_Store", "Thumbs.db", "desktop.ini"];

/** Filename patterns that must never be included in a profile bundle. */
export const ALWAYS_EXCLUDED_PATTERNS: readonly RegExp[] = [/\.env$/, /^\.env\./, /\.pem$/i];

/** Content patterns that indicate a file contains secret material. */
const SECRET_CONTENT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /-----BEGIN CERTIFICATE-----.*-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/s,
];

/**
 * Scan a profile bundle directory for security violations.
 * Returns a list of violations; empty array means the bundle is clean.
 */
export async function scanProfileBundle(dir: string): Promise<ScrubViolation[]> {
  const violations: ScrubViolation[] = [];

  async function scan(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(dir, fullPath);

      // Check excluded filenames
      if ((ALWAYS_EXCLUDED_FILES as string[]).includes(entry.name)) {
        continue;
      }

      // Check excluded filename patterns
      const nameViolation = ALWAYS_EXCLUDED_PATTERNS.find((p) => p.test(entry.name));
      if (nameViolation) {
        violations.push({
          file: relPath,
          reason: `filename matches excluded pattern: ${nameViolation}`,
        });
        continue;
      }

      if (entry.isDirectory()) {
        await scan(fullPath);
        continue;
      }

      // Check file content for secret material
      if (entry.isFile()) {
        try {
          const content = await fs.readFile(fullPath, "utf8");
          for (const pattern of SECRET_CONTENT_PATTERNS) {
            if (pattern.test(content)) {
              violations.push({
                file: relPath,
                reason: "file contains secret/private key material",
              });
              break;
            }
          }
        } catch {
          // Binary or unreadable file — skip content check
        }
      }
    }
  }

  await scan(dir);
  return violations;
}
