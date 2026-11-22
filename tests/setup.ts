import { configure } from '@testing-library/react';

/**
 * 测试全局配置。
 *
 * 并行跑 80+ 个文件时（老机器 + jsdom 环境创建开销），
 * `findBy*`/`waitFor` 的默认 1s 异步超时会产生假红——实测在
 * library/local-library、detail/metadata-editor、home/unified-sources
 * 三个用例上偶发，单跑必过。放宽到 4s 消除这类噪声；真正卡住的用例
 * 仍然会失败，只是多等几秒。
 */
configure({ asyncUtilTimeout: 4000 });

/**
 * 跨 Node/Electron 版本的标准内存 Storage Polyfill。
 * Node 22/25+ 自带未初始化的 experimental localStorage 对象，在缺乏路径时为无方法空对象，
 * 会污染 jsdom 测试环境中的 window.localStorage。此处提供标准的 W3C Storage 实现。
 */
class MemoryStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(String(key)) ? this.store.get(String(key))! : null;
  }

  key(index: number): string | null {
    const keys = Array.from(this.store.keys());
    return keys[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(String(key));
  }

  setItem(key: string, value: string): void {
    this.store.set(String(key), String(value));
  }
}

const memoryStorage = new MemoryStorage();
try {
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    writable: true,
    configurable: true,
  });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', {
      value: memoryStorage,
      writable: true,
      configurable: true,
    });
  }
} catch {
  // ignore
}
