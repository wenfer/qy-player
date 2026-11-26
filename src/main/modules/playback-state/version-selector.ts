/**
 * 多版本片源优选器（QYP4-001）。
 * 逻辑单源位于 shared/media-version.ts，主进程统一由此导出使用。
 */
export {
  extractMediaVersionSpec,
  isSingleLayerDolbyVisionSource,
  normalizeVersionPreference,
  rankMediaVersions,
  selectBestMediaVersion,
  type MediaSourceLike,
  type MediaStreamLike,
  type MediaVersionSpec,
  type RankedMediaVersion,
  type VersionPreference,
  type VersionSelectOptions,
  type VideoRangeKind,
} from '../../../shared/media-version';
