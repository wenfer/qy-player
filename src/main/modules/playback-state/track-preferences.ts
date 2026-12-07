import type Database from 'better-sqlite3';

export interface MpvTrackInfo {
  id: number;
  type: 'video' | 'audio' | 'sub' | string;
  lang?: string;
  title?: string;
  codec?: string;
  selected?: boolean;
  external?: boolean;
  'main-selection'?: number;
}

export interface SeriesTrackPreference {
  scopeKey: string;
  audioLang: string | null;
  audioTitle: string | null;
  subLang: string | null;
  subTitle: string | null;
  secondarySubLang: string | null;
  secondarySubTitle: string | null;
  subDelay: number;
  updatedAt: number;
}

export type TrackPreferencePatch = Partial<Omit<SeriesTrackPreference, 'scopeKey' | 'updatedAt'>>;

const LANG_ALIASES: Record<string, string> = {
  zh: 'zh',
  chi: 'zh',
  zho: 'zh',
  chs: 'zh',
  cht: 'zh',
  cmn: 'zh',
  sc: 'zh',
  tc: 'zh',
  en: 'en',
  eng: 'en',
  ja: 'ja',
  jpn: 'ja',
  jp: 'ja',
  ko: 'ko',
  kor: 'ko',
  fr: 'fr',
  fre: 'fr',
  fra: 'fr',
  de: 'de',
  ger: 'de',
  deu: 'de',
  es: 'es',
  spa: 'es',
  ru: 'ru',
  rus: 'ru',
};

export const DEFAULT_CHINESE_SLANG = 'chi,chs,zh-cn,zh-hans,zho,zh,cht,zh-tw,zh-hant';

export function resolveEffectiveSubLang(configured?: string | null): string {
  const trimmed = typeof configured === 'string' ? configured.trim() : '';
  return trimmed || DEFAULT_CHINESE_SLANG;
}

const CHINESE_TITLE_RE =
  /简体|簡體|简中|简英|简日|中英|双语|雙語|中文|中字|国语|國語|普通话|汉语|汉化|繁体|繁體|繁中|繁英|繁日|正体|正體|chinese|simplified|traditional|\b(?:chs|cht|sc|tc)\b|\bzh[-_ ]?(?:hans|hant|cn|tw|hk|sg)\b/i;

const SIMPLIFIED_TITLE_RE =
  /简体|簡體|简中|简英|简日|simplified|\bchs\b|\bsc\b|zh[-_ ]?(?:hans|cn)/i;

const TRADITIONAL_TITLE_RE =
  /繁体|繁體|繁中|繁英|繁日|正体|正體|traditional|\bcht\b|\btc\b|zh[-_ ]?(?:hant|tw|hk)/i;

const BILINGUAL_TITLE_RE = /双语|雙語|中英|简英|繁英|简日|繁日/i;
const FORCED_TITLE_RE = /forced|强制|強制|signs|特效|歌曲|commentary|评论|評論/i;

export function isChineseSubtitleTrack(track: {
  lang?: string | null;
  title?: string | null;
}): boolean {
  if (canonicalLang(track.lang) === 'zh') return true;
  return CHINESE_TITLE_RE.test(track.title ?? '');
}

function scoreChineseSubtitleTrack(
  track: MpvTrackInfo,
  preferTraditional: boolean
): number {
  const langLower = (track.lang ?? '').trim().toLowerCase();
  const title = track.title ?? '';
  let score = 100;

  const isSimplified =
    ['chs', 'zh-cn', 'zh-hans', 'sc'].includes(langLower) || SIMPLIFIED_TITLE_RE.test(title);
  const isTraditional =
    ['cht', 'zh-tw', 'zh-hant', 'zh-hk', 'tc'].includes(langLower) ||
    TRADITIONAL_TITLE_RE.test(title);

  if (isSimplified) {
    score += preferTraditional ? 10 : 40;
  }
  if (isTraditional) {
    score += preferTraditional ? 40 : 15;
  }
  if (BILINGUAL_TITLE_RE.test(title)) {
    score += 5;
  }
  if (track.external === true) {
    score += 25;
  }
  if (FORCED_TITLE_RE.test(title)) {
    score -= 35;
  }
  return score;
}

/**
 * 从当前轨道列表中按偏好选出最合适的默认字幕轨（未显式指定时默认优先中文字幕，简体优先于繁体/双语）。
 */
export function pickPreferredSubtitleTrack(
  tracks: ReadonlyArray<MpvTrackInfo>,
  preferredLangList?: string | null
): MpvTrackInfo | null {
  const candidates = tracks.filter((t) => t.type === 'sub' && Number.isFinite(t.id));
  if (candidates.length === 0) return null;

  const effective = resolveEffectiveSubLang(preferredLangList);
  const tokens = effective
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  if (canonicalLang(tokens[0]) === 'zh') {
    const preferTraditional = ['cht', 'zh-tw', 'zh-hant', 'zh-hk', 'tc'].includes(tokens[0]);
    let best: MpvTrackInfo | null = null;
    let bestScore = -Infinity;
    for (const track of candidates) {
      if (!isChineseSubtitleTrack(track)) continue;
      const score = scoreChineseSubtitleTrack(track, preferTraditional);
      if (score > bestScore) {
        best = track;
        bestScore = score;
      }
    }
    return best;
  }

  const wanted = new Set(tokens.map((t) => canonicalLang(t)).filter(Boolean));
  let best: MpvTrackInfo | null = null;
  let bestScore = -Infinity;
  for (const track of candidates) {
    const lang = canonicalLang(track.lang);
    if (!wanted.has(lang)) continue;
    let score = 100;
    if (track.external === true) score += 25;
    if (FORCED_TITLE_RE.test(track.title ?? '')) score -= 35;
    if (score > bestScore) {
      best = track;
      bestScore = score;
    }
  }
  return best;
}

export function canonicalLang(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const base = trimmed.split(/[-_]/)[0];
  return LANG_ALIASES[trimmed] ?? LANG_ALIASES[base] ?? base;
}

/**
 * 构建按剧记忆键：`series:{provider}:{serverId}:{seriesId}`。
 * 当调用方仅有 `seriesName` 而未提供 `seriesId` 时退化使用归一化剧名，保证本地与在线均可按剧复用。
 */
export function buildSeriesPreferenceScope(ctx?: {
  mediaType?: string;
  serverId?: number;
  seriesId?: string;
  seriesName?: string;
  mediaId?: string;
}): string | null {
  if (!ctx?.mediaType) return null;
  const provider = ctx.mediaType;
  const serverId = ctx.serverId ?? 0;
  const seriesKey = ctx.seriesId?.trim() || ctx.seriesName?.trim();
  if (!seriesKey) return null;
  return `series:${provider}:${serverId}:${seriesKey}`;
}

/**
 * 从当前 MPV track-list 中按语言特征与标题优先级匹配目标轨道：
 * 1) 语言规范码精确/同族一致 + 标题包含匹配；
 * 2) 仅语言规范码同族匹配；
 * 3) 当轨道无 lang 字段或要求精确标题时按标题子串匹配。
 */
export function matchTrackByPreference(
  tracks: ReadonlyArray<MpvTrackInfo>,
  targetType: 'audio' | 'sub',
  prefLang?: string | null,
  prefTitle?: string | null,
  excludeId?: number
): MpvTrackInfo | null {
  const candidates = tracks.filter(
    (t) => t.type === targetType && Number.isFinite(t.id) && t.id !== excludeId
  );
  if (candidates.length === 0) return null;

  const targetLang = canonicalLang(prefLang);
  const targetTitle = prefTitle?.trim().toLowerCase() ?? '';

  if (targetLang && targetTitle) {
    const exactBoth = candidates.find(
      (t) =>
        canonicalLang(t.lang) === targetLang &&
        (t.title ?? '').toLowerCase().includes(targetTitle)
    );
    if (exactBoth) return exactBoth;
  }

  if (targetLang) {
    const langMatch = candidates.find((t) => canonicalLang(t.lang) === targetLang);
    if (langMatch) return langMatch;
  }

  if (targetTitle) {
    const titleMatch = candidates.find((t) =>
      (t.title ?? '').toLowerCase().includes(targetTitle)
    );
    if (titleMatch) return titleMatch;
  }

  return null;
}

/**
 * 构建 uosc `open-menu` JSON 菜单：包含全部可用字幕的「设为主字幕 / 设为双语副字幕 / 关闭副字幕」
 * 以及字幕延迟 ±0.1s / ±0.5s / 归零选项，兼容 mpv 0.32+ `secondary-sid`。
 */
export function buildDualSubUoscMenu(
  tracks: ReadonlyArray<MpvTrackInfo>,
  state: { sid?: number; secondarySid?: number | 'no'; subDelay?: number }
): Record<string, unknown> {
  const subs = tracks.filter((t) => t.type === 'sub');
  const secId = typeof state.secondarySid === 'number' ? state.secondarySid : 0;
  const delay = typeof state.subDelay === 'number' ? state.subDelay : 0;
  const delayText = `${delay >= 0 ? '+' : ''}${delay.toFixed(1)}s`;

  const items: Array<Record<string, unknown>> = [
    {
      title: '关闭双语副字幕',
      hint: secId === 0 ? '当前' : undefined,
      active: secId === 0,
      value: ['script-message', 'qy-set-secondary-sid', '0'],
    },
    ...subs.map((sub) => {
      const isPrimary = sub.id === state.sid || Boolean(sub.selected);
      const isSecondary = sub.id === secId;
      const parts = [sub.title?.trim(), sub.lang?.toUpperCase(), sub.codec].filter(Boolean);
      const label = parts.join(' · ') || `字幕轨 #${sub.id}`;
      return {
        title: `副字幕: ${label}`,
        hint: isSecondary ? '副字幕生效中' : isPrimary ? '主字幕' : undefined,
        active: isSecondary,
        value: ['script-message', 'qy-set-secondary-sid', String(sub.id)],
      };
    }),
    {
      title: `字幕延迟 -0.5s (当前 ${delayText})`,
      value: ['script-message', 'qy-add-sub-delay', '-0.5'],
    },
    {
      title: '字幕延迟 -0.1s',
      value: ['script-message', 'qy-add-sub-delay', '-0.1'],
    },
    {
      title: '字幕延迟 +0.1s',
      value: ['script-message', 'qy-add-sub-delay', '0.1'],
    },
    {
      title: '字幕延迟 +0.5s',
      value: ['script-message', 'qy-add-sub-delay', '0.5'],
    },
    {
      title: '重置字幕延迟 (0.0s)',
      value: ['script-message', 'qy-add-sub-delay', 'reset'],
    },
    {
      title: '增大字幕字号 (+4)',
      value: ['script-message', 'qy-add-sub-font', '4'],
    },
    {
      title: '减小字幕字号 (-4)',
      value: ['script-message', 'qy-add-sub-font', '-4'],
    },
    {
      title: '字幕位置上移 (-4%)',
      value: ['script-message', 'qy-add-sub-pos', '-4'],
    },
    {
      title: '字幕位置下移 (+4%)',
      value: ['script-message', 'qy-add-sub-pos', '4'],
    },
  ];

  return {
    type: 'qy-dual-subtitles',
    title: '双语副字幕与延迟',
    items,
  };
}

export function createTrackPreferenceStore(db: Database.Database) {
  return {
    get(scopeKey: string): SeriesTrackPreference | null {
      const row = db
        .prepare(
          `SELECT scope_key, audio_lang, audio_title, sub_lang, sub_title,
                  secondary_sub_lang, secondary_sub_title, sub_delay, updated_at
             FROM track_preferences
            WHERE scope_key = ?`
        )
        .get(scopeKey) as
        | {
            scope_key: string;
            audio_lang: string | null;
            audio_title: string | null;
            sub_lang: string | null;
            sub_title: string | null;
            secondary_sub_lang: string | null;
            secondary_sub_title: string | null;
            sub_delay: number;
            updated_at: number;
          }
        | undefined;
      if (!row) return null;
      return {
        scopeKey: row.scope_key,
        audioLang: row.audio_lang,
        audioTitle: row.audio_title,
        subLang: row.sub_lang,
        subTitle: row.sub_title,
        secondarySubLang: row.secondary_sub_lang,
        secondarySubTitle: row.secondary_sub_title,
        subDelay: Number(row.sub_delay) || 0,
        updatedAt: row.updated_at,
      };
    },

    upsert(scopeKey: string, patch: TrackPreferencePatch): SeriesTrackPreference {
      const cur = this.get(scopeKey);
      const next = {
        audioLang: patch.audioLang !== undefined ? patch.audioLang : (cur?.audioLang ?? null),
        audioTitle: patch.audioTitle !== undefined ? patch.audioTitle : (cur?.audioTitle ?? null),
        subLang: patch.subLang !== undefined ? patch.subLang : (cur?.subLang ?? null),
        subTitle: patch.subTitle !== undefined ? patch.subTitle : (cur?.subTitle ?? null),
        secondarySubLang:
          patch.secondarySubLang !== undefined ? patch.secondarySubLang : (cur?.secondarySubLang ?? null),
        secondarySubTitle:
          patch.secondarySubTitle !== undefined ? patch.secondarySubTitle : (cur?.secondarySubTitle ?? null),
        subDelay: patch.subDelay !== undefined ? patch.subDelay : (cur?.subDelay ?? 0),
      };
      db.prepare(
        `INSERT INTO track_preferences (
           scope_key, audio_lang, audio_title, sub_lang, sub_title,
           secondary_sub_lang, secondary_sub_title, sub_delay, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
         ON CONFLICT(scope_key) DO UPDATE SET
           audio_lang = excluded.audio_lang,
           audio_title = excluded.audio_title,
           sub_lang = excluded.sub_lang,
           sub_title = excluded.sub_title,
           secondary_sub_lang = excluded.secondary_sub_lang,
           secondary_sub_title = excluded.secondary_sub_title,
           sub_delay = excluded.sub_delay,
           updated_at = unixepoch()`
      ).run(
        scopeKey,
        next.audioLang,
        next.audioTitle,
        next.subLang,
        next.subTitle,
        next.secondarySubLang,
        next.secondarySubTitle,
        next.subDelay
      );
      return this.get(scopeKey)!;
    },
  };
}

export interface PlayerTrackBridge {
  getTracks(): Promise<unknown[]>;
  setTrack(type: 'aid' | 'sid' | 'vid', id: number): Promise<void>;
  setSecondarySubtitle(id: number | 'no'): Promise<{ supported: boolean }>;
  setSubtitleDelay(delaySeconds: number): Promise<void>;
  getProperty(name: string): Promise<unknown>;
  showText(text: string, durationMs?: number): Promise<void>;
  sendUoscMenu(menuPayload: Record<string, unknown>): Promise<void>;
}

/**
 * 切集 file-loaded 后按系列作用域应用记忆的音轨/主字幕/双语副字幕与字幕延迟；
 * 若当前剧集无记忆主字幕且未跳过默认匹配，则按偏好（默认优先中文）自动选中最佳字幕。
 */
export async function applySeriesTrackPreferences(
  player: PlayerTrackBridge,
  store: ReturnType<typeof createTrackPreferenceStore>,
  scopeKey: string | null,
  options?: { preferredSubLang?: string | null; skipDefaultSub?: boolean }
): Promise<void> {
  // 重置上一条目的双语副字幕残留（mpv secondary-sid 跨 loadfile 持久）
  await player.setSecondarySubtitle('no').catch(() => {});
  const pref = scopeKey ? store.get(scopeKey) : null;
  if (!pref && options?.skipDefaultSub) return;

  const tracks = (await player.getTracks()) as MpvTrackInfo[];
  if (!Array.isArray(tracks) || tracks.length === 0) return;

  let appliedPrimarySub = false;
  if (pref) {
    if (pref.audioLang || pref.audioTitle) {
      const audioMatch = matchTrackByPreference(tracks, 'audio', pref.audioLang, pref.audioTitle);
      if (audioMatch) {
        await player.setTrack('aid', audioMatch.id).catch(() => {});
      }
    }

    let primarySubId: number | undefined;
    if (pref.subLang || pref.subTitle) {
      const subMatch = matchTrackByPreference(tracks, 'sub', pref.subLang, pref.subTitle);
      if (subMatch) {
        primarySubId = subMatch.id;
        appliedPrimarySub = true;
        await player.setTrack('sid', subMatch.id).catch(() => {});
      }
    }

    if (pref.secondarySubLang || pref.secondarySubTitle) {
      const secMatch = matchTrackByPreference(
        tracks,
        'sub',
        pref.secondarySubLang,
        pref.secondarySubTitle,
        primarySubId
      );
      if (secMatch) {
        await player.setSecondarySubtitle(secMatch.id);
      }
    }

    if (Math.abs(pref.subDelay) > 0.001) {
      await player.setSubtitleDelay(pref.subDelay).catch(() => {});
    }
  }

  if (!appliedPrimarySub && !options?.skipDefaultSub) {
    const bestSub = pickPreferredSubtitleTrack(tracks, options?.preferredSubLang);
    if (bestSub) {
      const currentSub = tracks.find((t) => t.type === 'sub' && t.selected);
      if ((!currentSub || currentSub.id !== bestSub.id) && (!currentSub?.external || bestSub.external)) {
        await player.setTrack('sid', bestSub.id).catch(() => {});
      }
    }
  }
}

