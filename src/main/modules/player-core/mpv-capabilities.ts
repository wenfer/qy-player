import { execFileSync } from 'child_process';

export interface MpvVersion {
  major: number;
  minor: number;
}

export interface MpvCapabilities {
  version: MpvVersion | null;
  options: Set<string>;
}

const capabilityCache = new Map<string, MpvCapabilities>();

/**
 * Parse `mpv --list-options` output into supported CLI option names (without leading `--`).
 */
export function parseMpvOptions(stdout: string): Set<string> {
  const options = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s+--([a-z0-9][a-z0-9-]*)(?:\s|$)/);
    if (match) {
      options.add(match[1]);
    }
  }
  return options;
}

/**
 * Parse `mpv --version` output into `{ major, minor }`, or `null` for unversioned builds.
 */
export function parseMpvVersion(stdout: string): MpvVersion | null {
  const match = stdout.match(/\bmpv\s+v?(\d+)\.(\d+)(?:\.\d+)?\b/i);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
  };
}

/**
 * Check whether `version` is at least `major.minor`.
 * Unversioned builds (`null`, e.g. git snapshots) are treated as modern.
 */
export function isMpvVersionAtLeast(
  version: MpvVersion | null,
  major: number,
  minor: number
): boolean {
  if (version === null) return true;
  return version.major > major || (version.major === major && version.minor >= minor);
}

/**
 * Filter CLI arguments against the set of options supported by the target mpv binary.
 */
export function filterSupportedMpvArgs(args: string[], supported: Set<string>): string[] {
  if (supported.size === 0) return args;

  return args.filter((arg) => {
    const match = arg.match(/^--([a-z0-9][a-z0-9-]*)(?:=|$)/);
    if (!match) return true;
    const name = match[1];
    if (supported.has(name)) return true;
    if (name.startsWith('no-') && !arg.includes('=') && supported.has(name.slice(3))) {
      return true;
    }
    return false;
  });
}

/**
 * Clear the cached mpv capability probes (for testing).
 */
export function clearMpvCapabilitiesCache(): void {
  capabilityCache.clear();
}

/**
 * Probe and cache supported CLI options and version for `mpvBinary`.
 * Returns `null` when probing is unavailable or fails, without caching failures.
 */
export function probeMpvCapabilities(
  mpvBinary: string,
  env: NodeJS.ProcessEnv
): MpvCapabilities | null {
  const cached = capabilityCache.get(mpvBinary);
  if (cached) return cached;

  if (typeof execFileSync !== 'function') return null;

  let options: Set<string>;
  try {
    const optionsOut = execFileSync(mpvBinary, ['--list-options'], {
      env,
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    options = parseMpvOptions(optionsOut);
  } catch {
    return null;
  }

  if (options.size === 0) return null;

  let version: MpvVersion | null = null;
  try {
    const versionOut = execFileSync(mpvBinary, ['--version'], {
      env,
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    version = parseMpvVersion(versionOut);
  } catch {
    version = null;
  }

  const caps: MpvCapabilities = { version, options };
  capabilityCache.set(mpvBinary, caps);
  return caps;
}
