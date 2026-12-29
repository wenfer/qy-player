import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

import { describeAuthError, describeNetworkError } from '../../../src/main/ipc/register-online';

describe('register-online error formatting', () => {
  it('formats aborted and socket hang up network errors cleanly', () => {
    expect(describeNetworkError(new Error('aborted'))).toBe('连接被中断或重置，请重试');
    expect(describeNetworkError(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))).toBe(
      '连接被中断或重置，请重试'
    );
    expect(describeNetworkError(new Error('socket hang up'))).toBe('连接被中断或重置，请重试');
  });

  it('formats auth HTTP errors and falls back to network error when no response', () => {
    expect(describeAuthError({ response: { status: 401 } })).toBe('用户名或密码错误');
    expect(describeAuthError({ response: { status: 400, data: 'Bad Request' } })).toBe(
      '认证请求被拒绝 (HTTP 400)，服务器返回: Bad Request'
    );
    expect(describeAuthError({ response: { status: 502 } })).toBe(
      '认证失败 (HTTP 502)，请检查服务器地址或类型'
    );
    expect(describeAuthError(new Error('aborted'))).toBe('连接被中断或重置，请重试');
  });
});
