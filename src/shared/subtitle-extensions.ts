export const SUBTITLE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.srt',
  '.ass',
  '.ssa',
  '.sub',
  '.vtt',
  '.smi',
]);

/** 判断（小写或原始）文件扩展名是否为受支持的字幕格式。 */
export function isSupportedSubtitleExt(ext: string): boolean {
  return SUBTITLE_EXTENSIONS.has(ext.toLowerCase());
}
