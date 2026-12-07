import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  scope: 'app' | 'page';
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * 渲染层错误边界：防止未捕获异常导致无边框窗口白屏死锁。
 * - `app` 外层提供重载与关闭应用兜底；
 * - `page` 内层保留标题栏与导航，支持局部重试或返回首页。
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '界面渲染遇到意外错误',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.scope}]`, error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleGoHome = (): void => {
    window.location.hash = '#/';
    this.setState({ hasError: false, message: '' });
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    const isApp = this.props.scope === 'app';
    return (
      <div className="h-full w-full min-h-[240px] flex flex-col items-center justify-center p-6 bg-background text-foreground text-center">
        <div className="max-w-md space-y-3 rounded-xl border border-border bg-card p-6">
          <h2 className="text-base font-semibold">
            {isApp ? '应用界面出现异常' : '当前页面加载出错'}
          </h2>
          <p className="text-xs text-muted-foreground break-words">{this.state.message}</p>
          <div className="flex items-center justify-center gap-2 pt-2">
            {isApp ? (
              <>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-3 py-1.5 rounded-lg text-xs bg-primary text-primary-foreground hover:bg-primary/90 focus-ring"
                >
                  重新加载
                </button>
                <button
                  type="button"
                  onClick={() => void window.electronAPI?.closeWindow?.()}
                  className="px-3 py-1.5 rounded-lg text-xs border border-border hover:bg-accent focus-ring"
                >
                  关闭窗口
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={this.handleReset}
                  className="px-3 py-1.5 rounded-lg text-xs bg-primary text-primary-foreground hover:bg-primary/90 focus-ring"
                >
                  重试
                </button>
                <button
                  type="button"
                  onClick={this.handleGoHome}
                  className="px-3 py-1.5 rounded-lg text-xs border border-border hover:bg-accent focus-ring"
                >
                  返回首页
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
}
