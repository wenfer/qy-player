import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Maximize2, Minimize2, X } from 'lucide-react';
import { useCompactModeStore } from '../../stores/compact-mode-store';
import { useAppModeStore } from '../../stores/app-mode-store';
import { BrandMark } from '../BrandMark';

/**
 * 自绘标题栏（QYP3-042）：窗口改成无边框后，拖动/最小化/最大化/关闭都得自己来。
 *
 * - 整条用 `-webkit-app-region: drag` 交给 Chromium 处理拖动；按钮区标
 *   `no-drag`，否则点击会被拖动手势吃掉。Electron 不会自动处理"双击标题栏
 *   最大化"（那是系统标题栏的行为），这里显式接一个 dblclick。
 * - 最大化状态由主进程推送（`WINDOW.ON_MAXIMIZE_CHANGE`）——WM 快捷键也能
 *   触发最大化，渲染层自己记状态会不同步。
 * - 关闭按钮即退出应用（关闭主窗口 = 退出，见 AGENTS.md 硬性约束 5）。
 * - 音乐模式的竖窄屏不显示最大化（QYP3-068n）：把一个 380×740 的竖屏铺满
 *   屏幕没有意义，双击标题栏也不再触发。精简浮窗的「还原窗口」不受影响
 *   （浮窗 profile 优先级更高，那条按钮是唯一的逃生口）。
 */

const DRAG = { WebkitAppRegion: 'drag' } as CSSProperties;
const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties;

export const TITLE_BAR_HEIGHT = 36;
export const COMPACT_TITLE_BAR_HEIGHT = 28;

// 右上角按钮：40×36 的点击区（比图标本身大得多，老机触摸板也好点）
const BTN =
  'h-full w-10 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-ring';
const BTN_SMALL =
  'h-full w-8 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-ring';
const CLOSE_BTN =
  'h-full w-10 flex items-center justify-center text-muted-foreground hover:text-destructive-foreground hover:bg-destructive transition-colors focus-ring';
const CLOSE_BTN_SMALL =
  'h-full w-8 flex items-center justify-center text-muted-foreground hover:text-destructive-foreground hover:bg-destructive transition-colors focus-ring';

export default function TitleBar({ compact = false }: { compact?: boolean }) {
  const [maximized, setMaximized] = useState(false);
  const exitCompact = useCompactModeStore((s) => s.exit);
  // QYP3-068n：音乐模式的竖窄屏没有最大化（浮窗里那条「还原窗口」仍保留）
  const isMusic = useAppModeStore((s) => s.mode === 'music');
  // QYP3-063：macOS 的系统红绿灯悬在自绘标题栏左端，标题内容要让位
  const isMac = window.electronAPI?.platform === 'darwin';

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(window.electronAPI.isWindowMaximized())
      .then((res) => {
        const value = (res as { data?: unknown } | undefined)?.data;
        if (!cancelled) setMaximized(value === true);
      })
      .catch(() => undefined);
    const unsubscribe = window.electronAPI.onWindowMaximizeChange(setMaximized);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const height = compact ? COMPACT_TITLE_BAR_HEIGHT : TITLE_BAR_HEIGHT;

  return (
    <div
      className="flex-none flex items-stretch justify-between apple-glass-titlebar select-none relative z-50 transition-colors"
      style={{ ...DRAG, height }}
      data-testid="title-bar"
    >
      <div
        className={`flex items-center gap-2.5 min-w-0 flex-1 ${isMac ? (compact ? 'pl-[64px]' : 'pl-[76px]') : 'px-3'}`}
        onDoubleClick={() => {
          if (!compact && !isMusic) void window.electronAPI.toggleMaximizeWindow();
        }}
      >
        <BrandMark
          size={compact ? 16 : 18}
          variant="icon"
          className="rounded-[4px]"
        />
        <span className={`font-semibold tracking-tight truncate ${compact ? 'text-[11px]' : 'text-xs'} text-foreground/80`}>
          QY Player
        </span>
      </div>

      <div className="flex items-stretch" style={NO_DRAG}>
        {compact ? (
          <button type="button" className={BTN_SMALL} onClick={exitCompact} aria-label="还原窗口" title="还原窗口">
            <Maximize2 size={13} />
          </button>
        ) : isMusic ? null : (
          <button
            type="button"
            className={BTN}
            onClick={() => void window.electronAPI.toggleMaximizeWindow()}
            aria-label={maximized ? '还原' : '最大化'}
            title={maximized ? '还原' : '最大化'}
          >
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        )}
        <button
          type="button"
          className={compact ? BTN_SMALL : BTN}
          onClick={() => void window.electronAPI.minimizeWindow()}
          aria-label="最小化"
          title="最小化"
        >
          <Minus size={compact ? 13 : 15} />
        </button>
        <button
          type="button"
          className={compact ? CLOSE_BTN_SMALL : CLOSE_BTN}
          onClick={() => void window.electronAPI.closeWindow()}
          aria-label="关闭"
          title="关闭"
        >
          <X size={compact ? 13 : 15} />
        </button>
      </div>
    </div>
  );
}

/** 自绘缩放热区的边/角（QYP3-042）；与 main/ipc 的 RESIZE_EDGES 白名单一致。 */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const EDGE_CLASS: Record<ResizeEdge, string> = {
  n: 'top-0 left-2 right-32 h-1.5 cursor-ns-resize',
  s: 'bottom-0 left-2 right-2 h-1.5 cursor-ns-resize',
  w: 'left-0 top-2 bottom-2 w-1.5 cursor-ew-resize',
  e: 'right-0 top-10 bottom-2 w-1.5 cursor-ew-resize',
  ne: 'top-10 right-0 w-3 h-3 cursor-nesw-resize',
  nw: 'top-0 left-0 w-3 h-3 cursor-nwse-resize',
  se: 'bottom-0 right-0 w-3 h-3 cursor-nwse-resize',
  sw: 'bottom-0 left-0 w-3 h-3 cursor-nesw-resize',
};

const EDGES = Object.keys(EDGE_CLASS) as ResizeEdge[];

/**
 * 无边框窗口的缩放热区（QYP3-042）：Linux 的无边框窗口没有系统边框可拖，
 * 这里贴 8 个透明热区，按住后把**鼠标位移增量**发给主进程改 bounds
 * （渲染层拿不到窗口在屏幕上的位置，只报增量才不会漂）。
 */
export function WindowResizeHandles() {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const start = (edge: ResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    cleanupRef.current?.();
    // jsdom 没有 setPointerCapture；真机上捕获后鼠标移出热区也继续收到 move
    event.currentTarget.setPointerCapture?.(event.pointerId);

    let rafId: number | null = null;
    let pendingDx = 0;
    let pendingDy = 0;

    const flush = (): void => {
      rafId = null;
      if (pendingDx !== 0 || pendingDy !== 0) {
        const dx = pendingDx;
        const dy = pendingDy;
        pendingDx = 0;
        pendingDy = 0;
        void window.electronAPI.resizeWindowBy(edge, dx, dy);
      }
    };

    const move = (e: PointerEvent): void => {
      if (rafId === null) {
        void window.electronAPI.resizeWindowBy(edge, e.movementX, e.movementY);
        rafId = requestAnimationFrame(flush);
      } else {
        pendingDx += e.movementX;
        pendingDy += e.movementY;
      }
    };

    const cleanup = (): void => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      pendingDx = 0;
      pendingDy = 0;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  // 容器贴顶贴边；右上角让出控制按钮区，确保盲点关闭与最大化/最小化不被遮挡
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50"
      aria-hidden="true"
    >
      {EDGES.map((edge) => (
        <div
          key={edge}
          className={`pointer-events-auto absolute ${EDGE_CLASS[edge]}`}
          data-testid={`resize-${edge}`}
          onPointerDown={start(edge)}
        />
      ))}
    </div>
  );
}
