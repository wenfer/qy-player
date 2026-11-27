/**
 * 豆瓣实验性元数据契约（严格遵循 ADR-0006）。
 *
 * 1. 默认关闭，仅在设置显式启用且未触发 UPSTREAM_CHANGED 熔断时才工作；
 * 2. 只读公开页，严禁携带 Cookie / 模拟登录 / 第三方反代；
 * 3. 结构锚点变化立即 fail-closed 返回 UPSTREAM_CHANGED，绝不用空结果覆盖库内数据。
 */

export const DOUBAN_PLUGIN_ID = 'douban';
export const DOUBAN_ALLOWED_HOSTS = ['movie.douban.com'] as const;
export const DOUBAN_POSTER_HOST_SUFFIX = '.doubanio.com';
export const DOUBAN_MIN_INTERVAL_MS = 3000;
export const DOUBAN_CACHE_TTL_SEC = 30 * 24 * 60 * 60;

export interface DoubanSuggestItem {
  id: string;
  title: string;
  sub_title?: string;
  year?: string;
  url: string;
  type?: string;
  img?: string;
}

export interface DoubanDetailData {
  id: string;
  title: string;
  ratingValue: number | null;
  ratingCount: number | null;
  year?: string;
  summary?: string;
  shortComments: string[];
  fetchedAt: number;
}

export type DoubanContractValidation<T> =
  | { ok: true; data: T }
  | { ok: false; code: 'UPSTREAM_CHANGED'; reason: string };

/** 校验豆瓣 subject_suggest 公开 JSON 结构。 */
export function validateDoubanSuggestPayload(
  raw: unknown
): DoubanContractValidation<DoubanSuggestItem[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣搜索响应已不是数组格式' };
  }
  const items: DoubanSuggestItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) {
      return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣搜索条目结构无效' };
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.url !== 'string') {
      return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣搜索缺少必要字段 id/title/url' };
    }
    items.push({
      id: row.id,
      title: row.title,
      ...(typeof row.sub_title === 'string' ? { sub_title: row.sub_title } : {}),
      ...(typeof row.year === 'string' ? { year: row.year } : {}),
      url: row.url,
      ...(typeof row.type === 'string' ? { type: row.type } : {}),
      ...(typeof row.img === 'string' ? { img: row.img } : {}),
    });
  }
  return { ok: true, data: items };
}

function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 校验豆瓣公开条目页中的 schema.org JSON-LD 与公开短评片段。 */
export function validateDoubanDetailLd(
  subjectId: string,
  html: string
): DoubanContractValidation<DoubanDetailData> {
  if (!html || typeof html !== 'string') {
    return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣详情页返回为空' };
  }
  const ldMatch = /<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!ldMatch?.[1]) {
    return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣页面缺少 ld+json 结构化数据锚点' };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(ldMatch[1].trim()) as Record<string, unknown>;
  } catch {
    return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣 ld+json 解析失败' };
  }

  const ldType = parsed['@type'];
  if ((ldType !== 'Movie' && ldType !== 'TVSeries') || typeof parsed.name !== 'string') {
    return { ok: false, code: 'UPSTREAM_CHANGED', reason: '豆瓣 ld+json 类型或名称字段变更' };
  }

  const agg = parsed.aggregateRating as { ratingValue?: string | number; ratingCount?: string | number } | undefined;
  const ratingValueRaw = agg?.ratingValue !== undefined ? Number(agg.ratingValue) : null;
  const ratingCountRaw = agg?.ratingCount !== undefined ? Number(agg.ratingCount) : null;

  const shortComments: string[] = [];
  const commentRe = /<span\s+class=["']short["'][^>]*>([\s\S]*?)<\/span>/gi;
  let m: RegExpExecArray | null;
  while ((m = commentRe.exec(html)) !== null && shortComments.length < 5) {
    const cleaned = decodeHtmlText(m[1] ?? '');
    if (cleaned) shortComments.push(cleaned);
  }

  const datePublished = typeof parsed.datePublished === 'string' ? parsed.datePublished.slice(0, 4) : undefined;
  const description = typeof parsed.description === 'string' ? parsed.description.trim() : undefined;

  return {
    ok: true,
    data: {
      id: subjectId,
      title: parsed.name.trim(),
      ratingValue: ratingValueRaw !== null && Number.isFinite(ratingValueRaw) ? ratingValueRaw : null,
      ratingCount: ratingCountRaw !== null && Number.isFinite(ratingCountRaw) ? ratingCountRaw : null,
      ...(datePublished ? { year: datePublished } : {}),
      ...(description ? { summary: description } : {}),
      shortComments,
      fetchedAt: Math.floor(Date.now() / 1000),
    },
  };
}
