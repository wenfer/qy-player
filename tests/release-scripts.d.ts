// Ambient types for the release-plumbing helpers used by
// .github/workflows/release.yml. Both implementations are plain .mjs; these
// declarations give the imports an explicit, typechecked contract.
declare module '*release-notes.mjs' {
  /** 抽取 CHANGELOG.md 里某个版本的段落（不含 `## ` 标题行），找不到返回 null。 */
  export function extractReleaseNotes(changelog: string, version: string): string | null;
}

declare module '*bump-version.mjs' {
  export function formatDisplayVersion(raw: string): string;
  export function getIsoYearWeek(date?: Date): { year2: number; week: number };
  export function computeNextWeeklyVersion(
    currentVersion: string,
    now?: Date
  ): { semver: string; display: string };
}
