import type { DanmakuSettings } from '../../../shared/danmaku-prefs';
import type { DanmakuComment } from './parser';

export interface CompiledDanmakuEvent {
  start: number;
  end: number;
  ass: string;
  row: number;
  mode: 'scroll' | 'top' | 'bottom';
  startX?: number;
  endX?: number;
  y: number;
  stylePrefix?: string;
  escapedText?: string;
}

const VIRTUAL_WIDTH = 1920;
const VIRTUAL_HEIGHT = 1080;

function areaMaxY(area: DanmakuSettings['displayArea']): number {
  switch (area) {
    case '1/4':
      return Math.round(VIRTUAL_HEIGHT * 0.25);
    case '1/2':
      return Math.round(VIRTUAL_HEIGHT * 0.5);
    case '3/4':
      return Math.round(VIRTUAL_HEIGHT * 0.75);
    case 'full':
    default:
      return VIRTUAL_HEIGHT - 36;
  }
}

export function estimateDanmakuTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += code <= 0x7f ? fontSize * 0.64 : fontSize * 1.12;
  }
  return Math.max(fontSize, Math.round(width + fontSize * 0.4));
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, ' ');
}

function hexToAssBgr(hex: string): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1).toUpperCase() : 'FFFFFF';
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H${b}${g}${r}&`;
}

function opacityToAssAlpha(opacity: number): string {
  const clamped = Math.min(1, Math.max(0.1, opacity));
  const alphaVal = Math.round((1 - clamped) * 255);
  return `&H${alphaVal.toString(16).padStart(2, '0').toUpperCase()}&`;
}

interface ScrollTrackSlot {
  tailEnteredAt: number;
  endAt: number;
}

/**
 * 纯函数无重叠防追尾弹幕排版编译器：
 * 将原始弹幕与外观参数编译为带虚拟分辨率（1920x1080）坐标、颜色、透明度的 libass `ass-events` 行。
 */
export function compileDanmakuAssEvents(
  comments: ReadonlyArray<DanmakuComment>,
  settings: DanmakuSettings
): CompiledDanmakuEvent[] {
  if (!comments || comments.length === 0) return [];
  const lineHeight = Math.max(24, Math.round(settings.fontSize * 1.45));
  const topMargin = 18;
  const maxY = areaMaxY(settings.displayArea);
  const maxRows = Math.max(1, Math.floor((maxY - topMargin) / lineHeight));

  const scrollTracks: ScrollTrackSlot[] = Array.from({ length: maxRows }, () => ({
    tailEnteredAt: -Infinity,
    endAt: -Infinity,
  }));
  const topTracks: number[] = Array.from({ length: maxRows }, () => -Infinity);
  const bottomTracks: number[] = Array.from({ length: maxRows }, () => -Infinity);

  const alphaTag = opacityToAssAlpha(settings.opacity);
  const scrollDuration = Math.max(5, settings.speed);
  const fixedDuration = Math.min(4.5, Math.max(2.5, scrollDuration * 0.6));
  const horizontalGapPx = Math.max(64, Math.round(settings.fontSize * 2.2));

  const ordered = [...comments]
    .map((c) => ({ ...c, start: c.time + settings.timeOffset }))
    .filter((c) => c.start >= 0)
    .sort((a, b) => a.start - b.start);

  const compiled: CompiledDanmakuEvent[] = [];

  for (const item of ordered) {
    if (settings.blockTopBottom && (item.mode === 'top' || item.mode === 'bottom')) continue;
    const text = escapeAssText(item.text.trim());
    if (!text) continue;

    const colorTag = hexToAssBgr(item.color);
    const baseStyle = `\\fs${settings.fontSize}\\1c${colorTag}\\3c&H101010&\\alpha${alphaTag}\\bord1.6\\shad0.8\\b1\\q2`;

    if (item.mode === 'top') {
      let chosen = -1;
      let bestEnd = Infinity;
      for (let r = 0; r < maxRows; r++) {
        if (topTracks[r] <= item.start && topTracks[r] < bestEnd) {
          chosen = r;
          bestEnd = topTracks[r];
        }
      }
      if (chosen === -1) continue;
      const end = item.start + fixedDuration;
      topTracks[chosen] = end;
      const y = topMargin + chosen * lineHeight;
      compiled.push({
        start: item.start,
        end,
        row: chosen,
        mode: 'top',
        y,
        ass: `{${baseStyle}\\an8\\pos(${VIRTUAL_WIDTH / 2},${y})}${text}`,
      });
    } else if (item.mode === 'bottom') {
      let chosen = -1;
      let bestEnd = Infinity;
      for (let r = 0; r < maxRows; r++) {
        if (bottomTracks[r] <= item.start && bottomTracks[r] < bestEnd) {
          chosen = r;
          bestEnd = bottomTracks[r];
        }
      }
      if (chosen === -1) continue;
      const end = item.start + fixedDuration;
      bottomTracks[chosen] = end;
      const y = VIRTUAL_HEIGHT - 44 - chosen * lineHeight;
      compiled.push({
        start: item.start,
        end,
        row: chosen,
        mode: 'bottom',
        y,
        ass: `{${baseStyle}\\an2\\pos(${VIRTUAL_WIDTH / 2},${y})}${text}`,
      });
    } else {
      const estW = estimateDanmakuTextWidth(item.text, settings.fontSize);
      const velocity = (VIRTUAL_WIDTH + estW) / scrollDuration;
      const tailEnterAt = item.start + (estW + horizontalGapPx) / velocity;
      const headReachLeftAt = item.start + VIRTUAL_WIDTH / velocity;
      const end = item.start + scrollDuration;

      // 碰撞检测 + 均匀分散选轨：在无追尾轨道中选最久未发弹幕的轨道，饱和时丢弃溢出避免重叠
      let chosen = -1;
      let bestTailEnteredAt = Infinity;
      for (let r = 0; r < maxRows; r++) {
        const slot = scrollTracks[r];
        if (slot.tailEnteredAt <= item.start && headReachLeftAt >= slot.endAt + 0.15) {
          if (slot.tailEnteredAt < bestTailEnteredAt) {
            chosen = r;
            bestTailEnteredAt = slot.tailEnteredAt;
          }
        }
      }
      if (chosen === -1) continue;
      scrollTracks[chosen] = { tailEnteredAt: tailEnterAt, endAt: end };
      const y = topMargin + chosen * lineHeight;
      const startX = VIRTUAL_WIDTH + Math.round(estW / 2);
      const endX = -Math.round(estW / 2);
      const stylePrefix = `${baseStyle}\\an8`;
      compiled.push({
        start: item.start,
        end,
        row: chosen,
        mode: 'scroll',
        startX,
        endX,
        y,
        stylePrefix,
        escapedText: text,
        ass: `{${stylePrefix}\\move(${startX},${y},${endX},${y})}${text}`,
      });
    }
  }
  return compiled;
}

/** 将编译后的事件序列化为轻量 TSV，供 danmaku.lua 按时间窗实时插值渲染。 */
export function serializeDanmakuTsv(events: ReadonlyArray<CompiledDanmakuEvent>): string {
  return events
    .map((ev) => {
      const safeAss = ev.ass.replace(/\t/g, ' ');
      if (ev.mode === 'scroll' && ev.startX !== undefined && ev.endX !== undefined && ev.stylePrefix) {
        return `${ev.start.toFixed(3)}\t${ev.end.toFixed(3)}\tS\t${ev.startX}\t${ev.endX}\t${ev.y}\t${ev.stylePrefix}\t${(ev.escapedText ?? '').replace(/\t/g, ' ')}`;
      }
      return `${ev.start.toFixed(3)}\t${ev.end.toFixed(3)}\tF\t0\t0\t${ev.y}\t${safeAss}\t`;
    })
    .join('\n');
}
