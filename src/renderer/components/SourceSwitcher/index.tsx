import { useState, useEffect, useRef, useMemo, useContext } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import {
  Sparkles,
  Server,
  FolderOpen,
  Globe,
  ChevronsUpDown,
  Search,
  Check,
  RefreshCw,
  SlidersHorizontal,
  X,
  HardDrive,
  Cloud,
} from 'lucide-react';
import {
  useSourceSwitcherStore,
  type UnifiedSourceEntry,
  type SourceCategory,
} from '../../stores/source-switcher-store';

/** 安全导航 Hook：在 Router 外部渲染时安全回退 */
function useSafeNavigate() {
  const ctx = useContext(UNSAFE_NavigationContext);
  return (to: string, options?: { state?: unknown }) => {
    if (!ctx || !ctx.navigator) return;
    (ctx.navigator as { push: (path: string, opts?: { state?: unknown }) => void }).push(to, options);
  };
}

function getIconForSource(entry: UnifiedSourceEntry) {
  if (entry.type === 'all') return Sparkles;
  if (entry.type === 'webdav') return Globe;
  if (entry.type === 'local') return HardDrive;
  if (entry.type === 'remote') return Cloud;
  return Server;
}

function RttBadge({ ping }: { ping?: { ok: boolean; rttMs: number | null; status: 'online' | 'offline' } }) {
  if (!ping) return null;
  if (!ping.ok || ping.rttMs === null) {
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] bg-destructive/10 text-destructive flex-shrink-0 ml-1.5">
        离线
      </span>
    );
  }
  const color =
    ping.rttMs < 80
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : ping.rttMs < 250
        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
        : 'bg-destructive/10 text-destructive';
  return (
    <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums flex-shrink-0 ml-1.5 ${color}`}>
      {ping.rttMs}ms
    </span>
  );
}

export default function SourceSwitcher({ className = '' }: { className?: string }) {
  const navigate = useSafeNavigate();
  const {
    sources,
    activeId,
    loading,
    isOpen,
    pingMap,
    setIsOpen,
    loadSources,
    pingSources,
    selectSource,
    getActiveEntry,
  } = useSourceSwitcherStore();

  const [searchQuery, setSearchQuery] = useState('');
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // 初始化加载媒体源列表
  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  // 点击外部自动收起
  useEffect(() => {
    if (!isOpen) return;
    void pingSources();

    function handleClickOutside(event: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(event.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, setIsOpen, pingSources]);

  const activeEntry = getActiveEntry();

  // 搜索过滤
  const filteredSources = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sources;
    return sources.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.detail.toLowerCase().includes(q) ||
        s.serverType?.toLowerCase().includes(q) ||
        s.remoteProvider?.toLowerCase().includes(q)
    );
  }, [sources, searchQuery]);

  // 分组划分
  const groupedSources = useMemo(() => {
    const groups: Record<SourceCategory, UnifiedSourceEntry[]> = {
      all: [],
      server: [],
      local: [],
      webdav: [],
      remote: [],
    };

    for (const item of filteredSources) {
      if (groups[item.type]) {
        groups[item.type].push(item);
      }
    }
    return groups;
  }, [filteredSources]);

  const handleSelect = (entry: UnifiedSourceEntry) => {
    selectSource(entry, navigate);
  };

  const handleOpenSettings = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsOpen(false);
    navigate('/media-sources');
  };

  const handleRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    void loadSources().then(() => pingSources());
  };

  return (
    <div className={`relative ${className}`} data-testid="source-switcher">
      {/* 触发卡片按钮（左上角显眼位置） */}
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-secondary/70 hover:bg-secondary border border-border text-left transition-colors duration-150 focus-ring ${
          isOpen ? 'bg-secondary border-primary/40' : ''
        }`}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={`当前媒体源：${activeEntry.name}，点击切换媒体源`}
      >
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-foreground truncate" title={activeEntry.name}>
            {activeEntry.name}
          </div>
        </div>
        <div className="text-muted-foreground/70 pl-1.5 flex-shrink-0">
          <ChevronsUpDown size={13} />
        </div>
      </button>

      {/* 下拉选择菜单 */}
      {isOpen && (
        <div
          ref={popoverRef}
          className="absolute left-0 mt-2 w-72 rounded-xl apple-glass-popover p-2 z-50 text-foreground overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          style={{
            top: '100%',
            maxWidth: 'calc(100vw - 2rem)',
          }}
          role="listbox"
          aria-label="选择媒体源"
        >
          {/* Spotlight 搜索框 */}
          <div className="relative mb-2 px-1 pt-1">
            <div className="relative flex items-center">
              <Search size={13} className="absolute left-2.5 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索媒体源与服务器…"
                className="w-full pl-7 pr-7 py-1.5 text-xs bg-secondary/70 hover:bg-secondary focus:bg-card border border-border focus:border-primary/50 rounded-lg text-foreground placeholder:text-muted-foreground/70 outline-none transition-colors"
                autoFocus
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 text-muted-foreground hover:text-foreground"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* 媒体源列表区域 */}
          <div className="max-h-80 overflow-y-auto space-y-3 px-1 py-1 scrollbar-hide">
            {/* 1. 全部媒体源 */}
            {groupedSources.all.length > 0 && (
              <div>
                {groupedSources.all.map((item) => {
                  const isSelected = item.id === activeId;
                  const Icon = getIconForSource(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => handleSelect(item)}
                      className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-left transition-colors duration-150 ${
                        isSelected
                          ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                          : 'hover:bg-accent text-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                            isSelected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          <Icon size={14} />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">{item.name}</div>
                          <div className="text-[10px] text-muted-foreground truncate">{item.detail}</div>
                        </div>
                      </div>
                      {isSelected && <Check size={14} className="text-primary flex-shrink-0 ml-2" />}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 2. 媒体服务器组 */}
            {groupedSources.server.length > 0 && (
              <div>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                  <Server size={12} />
                  <span>在线媒体服务器</span>
                </div>
                <div className="space-y-0.5 mt-0.5">
                  {groupedSources.server.map((item) => {
                    const isSelected = item.id === activeId;
                    const Icon = getIconForSource(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelect(item)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors duration-150 ${
                          isSelected
                            ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                            : 'hover:bg-accent text-foreground'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            size={14}
                            className={isSelected ? 'text-primary' : 'text-muted-foreground'}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{item.name}</div>
                            <div className="text-[10px] text-muted-foreground truncate">{item.detail}</div>
                          </div>
                        </div>
                        <div className="flex items-center flex-shrink-0">
                          <RttBadge ping={pingMap[item.id]} />
                          {isSelected && <Check size={13} className="text-primary flex-shrink-0 ml-1.5" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3. 本地与云端存储 */}
            {(groupedSources.local.length > 0 || groupedSources.webdav.length > 0) && (
              <div>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                  <FolderOpen size={12} />
                  <span>本地与云端目录</span>
                </div>
                <div className="space-y-0.5 mt-0.5">
                  {[...groupedSources.local, ...groupedSources.webdav].map((item) => {
                    const isSelected = item.id === activeId;
                    const Icon = getIconForSource(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelect(item)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors duration-150 ${
                          isSelected
                            ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                            : 'hover:bg-accent text-foreground'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            size={14}
                            className={isSelected ? 'text-primary' : 'text-muted-foreground'}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{item.name}</div>
                            <div className="text-[10px] text-muted-foreground truncate">{item.detail}</div>
                          </div>
                        </div>
                        <div className="flex items-center flex-shrink-0">
                          {item.type === 'webdav' && <RttBadge ping={pingMap[item.id]} />}
                          {isSelected && <Check size={13} className="text-primary flex-shrink-0 ml-1.5" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 4. 网盘与远程挂载 */}
            {groupedSources.remote.length > 0 && (
              <div>
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                  <Cloud size={12} />
                  <span>网盘与远程挂载</span>
                </div>
                <div className="space-y-0.5 mt-0.5">
                  {groupedSources.remote.map((item) => {
                    const isSelected = item.id === activeId;
                    const Icon = getIconForSource(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelect(item)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors duration-150 ${
                          isSelected
                            ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                            : 'hover:bg-accent text-foreground'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            size={14}
                            className={isSelected ? 'text-primary' : 'text-muted-foreground'}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{item.name}</div>
                            <div className="text-[10px] text-muted-foreground truncate">{item.detail}</div>
                          </div>
                        </div>
                        {isSelected && <Check size={13} className="text-primary flex-shrink-0 ml-1.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {filteredSources.length === 0 && (
              <div className="py-6 text-center text-xs text-muted-foreground">
                未找到匹配的媒体源
              </div>
            )}
          </div>

          {/* 底部管理操作栏 */}
          <div className="mt-2 pt-2 border-t border-border flex items-center justify-between px-1">
            <button
              type="button"
              onClick={handleOpenSettings}
              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:bg-accent px-2 py-1 rounded-md transition-colors"
            >
              <SlidersHorizontal size={11} />
              <span>管理媒体源</span>
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:bg-accent px-2 py-1 rounded-md transition-colors"
              title="重新加载媒体源"
            >
              <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
              <span>刷新</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
