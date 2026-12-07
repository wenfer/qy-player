import { describe, it, expect, vi, beforeEach } from 'vitest';

const { getMock, postMock, createMock } = vi.hoisted(() => {
  const getMock = vi.fn();
  const postMock = vi.fn();
  const createMock = vi.fn(() => ({
    get: getMock,
    post: postMock,
    defaults: { headers: { common: {} } },
    interceptors: { response: { use: vi.fn() } },
  }));
  return { getMock, postMock, createMock };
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

  it('sends standard Jellyfin 12.x MediaBrowser Authorization header alongside X-Emby-* headers', async () => {
    const client = new JellyfinClient('https://yj.192815.xyz:8443');
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization:
            'MediaBrowser Client="QY-Player", Device="QY-Player", DeviceId="qy-player-desktop", Version="1.0.0"',
          'X-Emby-Authorization':
            'MediaBrowser Client="QY-Player", Device="QY-Player", DeviceId="qy-player-desktop", Version="1.0.0"',
        }),
      })
    );

    postMock.mockResolvedValueOnce({
      data: { AccessToken: 'tok-yj-1', User: { Id: 'u-1' } },
    });
    const auth = await client.authenticate('admin', 'secret');
    expect(auth).toEqual({ accessToken: 'tok-yj-1', userId: 'u-1' });
    const createdInstance = createMock.mock.results[0].value;
    expect(createdInstance.defaults.headers.common.Authorization).toBe(
      'MediaBrowser Client="QY-Player", Device="QY-Player", DeviceId="qy-player-desktop", Version="1.0.0", Token="tok-yj-1"'
    );
    expect(createdInstance.defaults.headers.common['X-Emby-Token']).toBe('tok-yj-1');
  });

  it('maps getItems query params to Jellyfin PascalCase for case-sensitive servers like YiJie', async () => {
    const client = new JellyfinClient('https://yj.192815.xyz:8443', 'tok-1', 'u-1');
    getMock.mockResolvedValueOnce({ data: { Items: [] } });

    await client.getItems('lib-1', {
      includeItemTypes: 'Movie,Series',
      recursive: true,
      sortBy: 'DateCreated',
      sortOrder: 'Descending',
      limit: 50,
      startIndex: 10,
      searchTerm: '星际',
    });

    const params = getMock.mock.calls[0][1]?.params;
    expect(params).toMatchObject({
      UserId: 'u-1',
      ParentId: 'lib-1',
      IncludeItemTypes: 'Movie,Series',
      Recursive: true,
      SortBy: 'DateCreated',
      SortOrder: 'Descending',
      Limit: 50,
      StartIndex: 10,
      SearchTerm: '星际',
    });
    expect(params.includeItemTypes).toBeUndefined();
    expect(params.recursive).toBeUndefined();
    expect(params.sortBy).toBeUndefined();
    expect(params.sortOrder).toBeUndefined();
    expect(params.limit).toBeUndefined();
    expect(params.startIndex).toBeUndefined();
    expect(params.searchTerm).toBeUndefined();
  });

  it('falls back to /Items/Filters when /Genres returns 404 on YiJie', async () => {
    const client = new JellyfinClient('https://yj.192815.xyz:8443', 'tok-1', 'u-1');
    const err404 = Object.assign(new Error('Not Found'), { response: { status: 404 } });
    getMock
      .mockRejectedValueOnce(err404)
      .mockResolvedValueOnce({ data: { Genres: ['科幻', { Name: '动作' }, '科幻'] } });

    const genres = await client.getGenres('lib-1');
    expect(genres).toEqual(['科幻', '动作']);
    expect(getMock).toHaveBeenNthCalledWith(1, '/Genres', {
      params: { UserId: 'u-1', ParentId: 'lib-1' },
    });
    expect(getMock).toHaveBeenNthCalledWith(2, '/Items/Filters', {
      params: { UserId: 'u-1', ParentId: 'lib-1' },
    });
  });
});
