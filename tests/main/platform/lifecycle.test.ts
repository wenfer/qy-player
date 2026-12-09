import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearShutdownHooks,
  registerShutdownHook,
  runShutdownHooks,
} from '../../../src/main/modules/platform/lifecycle';

describe('LifecycleRegistry (shutdown hooks)', () => {
  beforeEach(() => {
    clearShutdownHooks();
  });

  it('executes registered hooks in LIFO order and clears registry', () => {
    const order: string[] = [];
    registerShutdownHook('first', () => order.push('first'));
    registerShutdownHook('second', () => order.push('second'));
    registerShutdownHook('third', () => order.push('third'));

    runShutdownHooks();
    expect(order).toEqual(['third', 'second', 'first']);

    // Running again after clear is a no-op
    runShutdownHooks();
    expect(order).toEqual(['third', 'second', 'first']);
  });

  it('isolates errors so throwing hooks do not block remaining hooks', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ran: string[] = [];

    registerShutdownHook('safe-1', () => ran.push('safe-1'));
    registerShutdownHook('broken', () => {
      throw new Error('boom');
    });
    registerShutdownHook('safe-2', () => ran.push('safe-2'));

    runShutdownHooks();
    expect(ran).toEqual(['safe-2', 'safe-1']);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
  });

  it('replaces existing hook when registered with the same name and supports unsubscribe', () => {
    const calls: string[] = [];
    registerShutdownHook('dup', () => calls.push('old'));
    registerShutdownHook('dup', () => calls.push('new'));
    const off = registerShutdownHook('removable', () => calls.push('removed'));
    off();

    runShutdownHooks();
    expect(calls).toEqual(['new']);
  });
});
