const SUBTITLE_EXTS = new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt']);

/** True when the (lowercased) extension is an importable subtitle format. */
export function isSupportedSubtitleExt(ext: string): boolean {
  return SUBTITLE_EXTS.has(ext);
}
