export type ShutdownHook = () => void;

interface HookEntry {
  name: string;
  fn: ShutdownHook;
}

const hooks: HookEntry[] = [];

/**
 * 注册主进程退出清理钩子（按后进先出 LIFO 顺序执行，单钩子异常不影响后续清理）。
 * 同名重复注册会先移除旧条目，保证测试或重复初始化场景幂等。
 */
export function registerShutdownHook(name: string, fn: ShutdownHook): () => void {
  const existingIdx = hooks.findIndex((h) => h.name === name);
  if (existingIdx !== -1) {
    hooks.splice(existingIdx, 1);
  }
  const entry: HookEntry = { name, fn };
  hooks.push(entry);

  return () => {
    const idx = hooks.indexOf(entry);
    if (idx !== -1) {
      hooks.splice(idx, 1);
    }
  };
}

/**
 * 执行全部已注册的退出清理钩子并清空注册表。
 */
export function runShutdownHooks(): void {
  const snapshot = hooks.splice(0, hooks.length);
  for (let i = snapshot.length - 1; i >= 0; i -= 1) {
    const { name, fn } = snapshot[i];
    try {
      fn();
    } catch (err) {
      console.error(`[lifecycle] shutdown hook "${name}" failed:`, err);
    }
  }
}

/**
 * 清空注册表（供单元测试隔离使用）。
 */
export function clearShutdownHooks(): void {
  hooks.length = 0;
}
