import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, Film, Loader2, Search, Trash2, X } from 'lucide-react';
import PosterCard from '../PosterCard';
import CardContextMenu from '../CardContextMenu';
import type { MediaItem } from '../HorizontalRow';
import type { UnifiedCard } from '../../../main/modules/catalog/unified-query';
import { unifiedToMediaItem } from '../../utils/media-card';
import { getServerMap } from '../../utils/server-images';
import { readSetting } from '../../utils/read-setting';
import { usePlayItem } from '../../hooks/use-play-item';
import { useCardContextMenu } from '../../hooks/use-card-context-menu';
import { useAppModeStore } from '../../stores/app-mode-store';

const MAX_HISTORY = 10;
export const OPEN_GLOBAL_SEARCH_EVENT = 'qy:open-global-search';

export function openGlobalSearchModal(): void {
  window.dispatchEvent(new CustomEvent(OPEN_GLOBAL_SEARCH_EVENT));
}

export function normalizeSearchHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_HISTORY) break;
  }
  return out;
}

export default function GlobalSearchModal() {
  const navigate = useNavigate();
  const mode = useAppModeStore((s) => s.mode);
  const playItem = usePlayItem();
  const { openContextMenu, contextMenuProps } = useCardContextMenu();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [searchedTerm, setSearchedTerm] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const loadHistory = useCallback(async () => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    try {
      const saved = await readSetting<unknown>('search.history');
      setHistory(normalizeSearchHistory(saved));
    } catch {
      // ignore
    }
  }, []);

  const saveHistory = useCallback((next: string[]) => {
    setHistory(next);
    if (typeof window.electronAPI?.setSettings === 'function') {
      void Promise.resolve(window.electronAPI.setSettings('search.history', next)).catch(() => {
        // ignore
      });
    }
  }, []);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (mode === 'music') return;
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    const onOpenEvent = () => {
      if (mode !== 'music') setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_GLOBAL_SEARCH_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_GLOBAL_SEARCH_EVENT, onOpenEvent);
    };
  }, [open, mode]);

  useEffect(() => {
    if (open) {
      void loadHistory();
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open, loadHistory]);

  const executeSearch = useCallback(
    async (rawTerm: string) => {
      const term = rawTerm.trim();
      if (!term) return;
      const seq = ++searchSeqRef.current;
      setQuery(term);
      setSearchedTerm(term);
      setLoading(true);
      setError(null);

      // 更新最近 10 条历史
      const nextHistory = normalizeSearchHistory([term, ...history]);
      saveHistory(nextHistory);

      try {
        const [searchRes, serverMap, sourceList] = await Promise.all([
          window.electronAPI.unifiedSearch(term, 1) as Promise<{
            ok: boolean;
            data?: { items: UnifiedCard[] };
            error?: { message: string };
          }>,
          typeof window.electronAPI?.getServers === 'function' ? getServerMap() : Promise.resolve(new Map()),
          typeof window.electronAPI?.listSources === 'function'
            ? (window.electronAPI.listSources() as Promise<Array<{ id: number; name: string; kind: string }>>)
            : Promise.resolve([]),
        ]);
        if (seq !== searchSeqRef.current) return;
        if (!searchRes.ok || !searchRes.data) {
          throw new Error(searchRes.error?.message ?? '搜索失败');
        }
        const sourceById = new Map(sourceList.map((s) => [s.id, s]));
        const mapped = searchRes.data.items.map((card) => {
          const media = unifiedToMediaItem(card, serverMap);
          let badge: string;
          if (card.ref.provider === 'catalog' || card.ref.provider === 'music') {
            const src = sourceById.get(card.ref.sourceId);
            badge = src ? (src.kind === 'webdav' ? `WebDAV · ${src.name}` : `本地 · ${src.name}`) : '本地';
          } else if (
            card.ref.provider === 'openlist' ||
            card.ref.provider === 'webdav-tree' ||
            card.ref.provider === '115'
          ) {
            badge = card.ref.provider === 'openlist' ? 'OpenList' : card.ref.provider === '115' ? '115 云盘' : 'WebDAV';
          } else {
            const srv = 'serverId' in card.ref ? serverMap.get(card.ref.serverId) : undefined;
            badge = srv?.name ?? (card.ref.provider === 'emby' ? 'Emby' : 'Jellyfin');
          }
          return { ...media, sourceBadge: badge };
        });
        setResults(mapped);
      } catch (e) {
        if (seq !== searchSeqRef.current) return;
        setError(e instanceof Error ? e.message : '搜索失败');
        setResults([]);
      } finally {
        if (seq === searchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [history, saveHistory]
  );

  if (!open || mode === 'music') return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-16 px-4 pb-8"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局跨源搜索"
        className="w-full max-w-3xl max-h-[80vh] flex flex-col bg-card border border-border rounded-xl shadow-2xl overflow-hidden text-foreground"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(query);
          }}
          className="flex items-center gap-2 px-4 py-3 border-b border-border"
        >
          <Search size={16} className="text-muted-foreground flex-shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="跨源搜索影片、剧集、本地/WebDAV 文件…"
            aria-label="全局搜索关键词"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setSearchedTerm('');
                setResults([]);
              }}
              aria-label="清空输入"
              className="p-1 text-muted-foreground hover:text-foreground rounded focus-ring"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="submit"
            disabled={!query.trim() || loading}
            className="px-3 py-1 bg-primary text-primary-foreground text-xs font-medium rounded-lg hover:bg-primary/90 disabled:opacity-40 focus-ring"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : '搜索'}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭全局搜索"
            className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg focus-ring"
          >
            <X size={15} />
          </button>
        </form>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {history.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                  <Clock size={12} />
                  最近搜索
                </span>
                <button
                  type="button"
                  onClick={() => saveHistory([])}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive focus-ring rounded px-1"
                >
                  <Trash2 size={11} />
                  清空历史
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {history.map((term) => (
                  <div
                    key={term}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-secondary border border-border text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => void executeSearch(term)}
                      className="hover:text-primary focus-ring rounded"
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      onClick={() => saveHistory(history.filter((h) => h !== term))}
                      aria-label={`删除历史 ${term}`}
                      className="text-muted-foreground hover:text-destructive focus-ring rounded-full"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="p-3 bg-destructive/10 text-destructive rounded-lg text-xs flex items-center justify-between">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void executeSearch(query)}
                className="underline focus-ring rounded"
              >
                重试
              </button>
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center text-muted-foreground text-sm gap-2">
              <Loader2 size={16} className="animate-spin" />
              正在跨源搜索…
            </div>
          ) : searchedTerm && results.length === 0 && !error ? (
            <div className="py-12 flex flex-col items-center justify-center text-muted-foreground text-sm">
              <Film size={32} className="opacity-30 mb-2" />
              未找到与「{searchedTerm}」匹配的内容
            </div>
          ) : results.length > 0 ? (
            <div>
              <p className="text-xs text-muted-foreground mb-3">共找到 {results.length} 条结果</p>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3">
                {results.map((item) => (
                  <PosterCard
                    key={`${item.serverType}-${item.serverId}-${item.id}`}
                    id={item.id}
                    name={item.name}
                    imageUrl={item.imageUrl}
                    year={item.year}
                    rating={item.rating}
                    type={item.type}
                    sourceBadge={item.sourceBadge}
                    seriesName={item.seriesName}
                    seasonNumber={item.seasonNumber}
                    episodeNumber={item.episodeNumber}
                    onContextMenu={(e) => openContextMenu(item, e)}
                    onClick={() => {
                      setOpen(false);
                      if (
                        item.catalogRef &&
                        (item.catalogRef.provider === 'openlist' ||
                          item.catalogRef.provider === 'webdav-tree' ||
                          item.catalogRef.provider === '115')
                      ) {
                        const parts = item.catalogRef.itemId.split('/');
                        parts.pop();
                        const dir = parts.join('/') || '/';
                        navigate(
                          `/remote/${item.catalogRef.provider}/${item.catalogRef.sourceId}?dir=${encodeURIComponent(dir)}`
                        );
                      } else if (item.catalogRef && 'sourceId' in item.catalogRef) {
                        navigate(`/browse/${item.catalogRef.sourceId}/item/${item.catalogRef.itemId}`);
                      } else {
                        navigate(`/detail/${item.serverType}/${item.serverId}/${item.id}`);
                      }
                    }}
                    onPlay={() => void playItem(item)}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {contextMenuProps && <CardContextMenu {...contextMenuProps} />}
    </div>
  );
}
