import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Loader2, AlertCircle, Film, Star } from 'lucide-react';
import { resolveItemPrimaryImage, type ServerMediaItemLike } from '../../utils/server-images';

export interface ActorSummary {
  Id?: string;
  Name: string;
  Type: string;
  Role?: string;
  PrimaryImageTag?: string;
}

interface FilmographyItem extends ServerMediaItemLike {
  Id: string;
  Name?: string;
  Type: string;
  ProductionYear?: number;
  CommunityRating?: number;
}

export default function ActorFilmographyDialog({
  open,
  actor,
  serverType,
  serverId,
  getImageUrl,
  onClose,
}: {
  open: boolean;
  actor: ActorSummary | null;
  serverType: string;
  serverId: number;
  getImageUrl: (itemId: string, imageType: string, tag?: string) => string | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState<FilmographyItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFilmography = useCallback(async () => {
    if (!open || !actor?.Id || !window.electronAPI?.getItems) return;
    setLoading(true);
    setError(null);
    try {
      const list = (await window.electronAPI.getItems(
        '',
        {
          personIds: actor.Id,
          recursive: true,
          includeItemTypes: 'Movie,Series',
          sortBy: 'ProductionYear',
          sortOrder: 'Descending',
          limit: 40,
        },
        Number.isInteger(serverId) ? serverId : undefined
      )) as FilmographyItem[];
      setItems(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载作品集失败');
    } finally {
      setLoading(false);
    }
  }, [open, actor?.Id, serverId]);

  useEffect(() => {
    void loadFilmography();
  }, [loadFilmography]);

  if (!open || !actor) return null;

  const avatarUrl = actor.Id ? getImageUrl(actor.Id, 'Primary', actor.PrimaryImageTag) : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${actor.Name} 的参演作品`}
        tabIndex={-1}
        className="w-full max-w-2xl max-h-[80vh] flex flex-col bg-card border border-border rounded-xl shadow-lg overflow-hidden text-foreground focus:outline-none"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-3 min-w-0">
            {avatarUrl ? (
              <img src={avatarUrl} alt={actor.Name} className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
            ) : (
              <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center text-sm font-bold text-muted-foreground flex-shrink-0">
                {actor.Name.charAt(0)}
              </div>
            )}
            <div className="min-w-0">
              <h3 className="text-base font-semibold truncate">{actor.Name}</h3>
              <p className="text-xs text-muted-foreground truncate">
                {actor.Role ? `饰演 ${actor.Role}` : actor.Type || '演职员'} · 媒体库内作品
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭作品集"
            className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg transition-colors focus-ring"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12" role="status">
              <Loader2 size={24} className="animate-spin text-muted-foreground" />
              <p className="text-xs text-muted-foreground mt-2">正在加载参演作品…</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-12" role="alert">
              <AlertCircle size={28} className="text-destructive mb-2" />
              <p className="text-xs text-muted-foreground mb-3">{error}</p>
              <button
                type="button"
                onClick={() => void loadFilmography()}
                className="px-3 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs focus-ring"
              >
                重试
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
              <Film size={28} className="opacity-30 mb-2" />
              <p className="text-xs">媒体库内暂无关联影视作品</p>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
              {items.map((work) => {
                const img = resolveItemPrimaryImage(work);
                const imgUrl = img ? getImageUrl(img.itemId, 'Primary', img.tag) : undefined;
                return (
                  <button
                    key={work.Id}
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate(`/detail/${serverType}/${serverId}/${work.Id}`);
                    }}
                    className="group text-left rounded-lg overflow-hidden bg-secondary/40 border border-border hover:border-primary/40 transition-colors focus-ring"
                  >
                    <div className="aspect-[2/3] bg-muted relative overflow-hidden">
                      {imgUrl ? (
                        <img src={imgUrl} alt={work.Name} className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-muted-foreground/30">
                          <Film size={24} />
                        </div>
                      )}
                      {work.CommunityRating !== undefined && (
                        <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px]">
                          <Star size={9} fill="currentColor" className="text-amber-400" />
                          {work.CommunityRating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <div className="p-2">
                      <div className="text-xs font-medium truncate">{work.Name}</div>
                      {work.ProductionYear && (
                        <div className="text-[10px] text-muted-foreground mt-0.5">{work.ProductionYear}</div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
