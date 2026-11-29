import { describe, it, expect, vi, beforeEach } from 'vitest';

const { getMock, createMock } = vi.hoisted(() => {
  const getMock = vi.fn();
  const createMock = vi.fn(() => ({
    get: getMock,
    post: vi.fn(),
    defaults: { headers: { common: {} } },
    interceptors: { response: { use: vi.fn() } },
  }));
  return { getMock, createMock };
});

vi.mock('axios', () => ({
  default: {
    create: createMock,
  },
}));

import { EmbyClient } from '../../../src/main/modules/online-connector/emby-client';
import { JellyfinClient } from '../../../src/main/modules/online-connector/jellyfin-client';

describe('JellyfinClient / EmbyClient getItemDetails validation & fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('falls back to /Users/{userId}/Items?Ids=... when primary returns null and does not cache null', async () => {
    const client = new EmbyClient('http://emby.local:8096', 'token-1', 'user-1');

    getMock
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({
        data: {
          Items: [{ Id: 'ep-1', Name: '第一集', Type: 'Episode', SeriesId: 'series-1' }],
        },
      });

    const first = await client.getItemDetails('ep-1');
    expect(first).toEqual({ Id: 'ep-1', Name: '第一集', Type: 'Episode', SeriesId: 'series-1' });
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(getMock.mock.calls[0][0]).toBe('/emby/Users/user-1/Items/ep-1');
    expect(getMock.mock.calls[1][0]).toBe('/emby/Users/user-1/Items');
    expect(getMock.mock.calls[1][1]).toMatchObject({ params: { Ids: 'ep-1' } });

    // Valid fallback result was cached -> third call hits cache without extra HTTP request.
    const second = await client.getItemDetails('ep-1');
    expect(second).toEqual(first);
    expect(getMock).toHaveBeenCalledTimes(2);
  });

  it('throws and avoids polluting cache when both primary and fallback return invalid payloads', async () => {
    const client = new JellyfinClient('http://jf.local:8096', 'token-2', 'user-2');

    getMock.mockResolvedValue({ data: '' });

    await expect(client.getItemDetails('bad-id')).rejects.toThrow('服务器返回了无效的媒体详情');
    await expect(client.getItemDetails('bad-id')).rejects.toThrow('服务器返回了无效的媒体详情');
    // Both attempts hit the network (never cached the invalid empty string)
    expect(getMock).toHaveBeenCalledTimes(4);
  });

  it('does not call fallback on 401/403 authentication errors', async () => {
    const client = new EmbyClient('http://emby.local:8096', 'bad-token', 'user-1');
    const authErr = Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
    getMock.mockRejectedValueOnce(authErr);

    await expect(client.getItemDetails('ep-401')).rejects.toThrow('Unauthorized');
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});
