import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server, type Socket } from 'net';
import { join } from 'path';
import { tmpdir } from 'os';
import { rmSync } from 'fs';
import { MpvIpcClient } from '../../../src/main/modules/player-core/mpv-ipc-client';

/**
 * mpv IPC 连接竞态（QYP3-033 附带修复）：`MpvProcessManager.start` 只轮询
 * socket 文件是否存在，而文件由 bind() 创建、listen() 之后才可连接；窗口
 * 之间 connect 会拿到 ECONNREFUSED（用户实测：
 * `connect ECONNREFUSED /tmp/qy-player/mpv-*.sock`）。连接必须做有界重试。
 */

const servers: Server[] = [];
const paths: string[] = [];

function socketPath(name: string): string {
  const p = join(tmpdir(), `qy-ipc-${process.pid}-${Date.now()}-${name}.sock`);
  paths.push(p);
  return p;
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
}

afterEach(async () => {
  await Promise.all(
    servers.map((s) => new Promise<void>((r) => s.close(() => r())))
  );
  servers.length = 0;
  for (const p of paths) {
    try {
      rmSync(p, { force: true });
    } catch {
      // ignore
    }
  }
  paths.length = 0;
});

describe('MpvIpcClient.connect retry (QYP3-033)', () => {
  it('connects when the socket is already listening', async () => {
    const p = socketPath('ready');
    const server = createServer((sock) => sock.on('data', () => {}));
    servers.push(server);
    await listen(server, p);

    const client = new MpvIpcClient(p);
    await client.connect(5, 20);
    expect(client.isConnected()).toBe(true);
    client.disconnect();
  });

  it('retries until the socket starts listening (bind/listen race)', async () => {
    const p = socketPath('delayed');
    const server = createServer((sock) => sock.on('data', () => {}));
    servers.push(server);
    // 文件尚未创建 → 首批 connect 失败；120ms 后才 listen
    setTimeout(() => {
      void listen(server, p);
    }, 120);

    const client = new MpvIpcClient(p);
    await client.connect(30, 20);
    expect(client.isConnected()).toBe(true);
    client.disconnect();
  });

  it('rejects after the retries are exhausted when nothing is listening', async () => {
    const p = socketPath('never');
    const client = new MpvIpcClient(p);
    await expect(client.connect(2, 10)).rejects.toBeTruthy();
    expect(client.isConnected()).toBe(false);
  });

  it('does not throw unhandled error when peer drops or socket errors after connect and rejects in-flight commands', async () => {
    const p = socketPath('reset');
    let serverSock: Socket | undefined;
    const server = createServer((sock) => {
      serverSock = sock;
      sock.on('data', () => {});
    });
    servers.push(server);
    await listen(server, p);

    const client = new MpvIpcClient(p);
    let disconnectCount = 0;
    client.on('disconnect', () => {
      disconnectCount += 1;
    });
    await client.connect(5, 20);
    expect(client.isConnected()).toBe(true);

    const pending1 = client.command('get_property', 'time-pos');
    const internalSock = (client as unknown as { socket: Socket }).socket;
    internalSock.emit('error', new Error('EPIPE'));

    await expect(pending1).rejects.toThrow('EPIPE');
    expect(client.isConnected()).toBe(false);
    expect(disconnectCount).toBe(1);
    (serverSock as Socket | undefined)?.destroy();

    const p2 = socketPath('destroy');
    let serverSock2: Socket | undefined;
    const server2 = createServer((sock) => {
      serverSock2 = sock;
      sock.on('data', () => {});
    });
    servers.push(server2);
    await listen(server2, p2);

    const client2 = new MpvIpcClient(p2);
    await client2.connect(5, 20);
    const pending2 = client2.command('get_property', 'duration');
    (serverSock2 as Socket | undefined)?.destroy();

    await expect(pending2).rejects.toThrow();
    expect(client2.isConnected()).toBe(false);
  });

  it('parses sticky multiple JSON messages and split partial chunks accurately', async () => {
    const p = socketPath('framing');
    let serverSock: Socket | undefined;
    const server = createServer((sock) => {
      serverSock = sock;
      sock.on('data', () => {});
    });
    servers.push(server);
    await listen(server, p);

    const client = new MpvIpcClient(p);
    const events: unknown[] = [];
    client.on('property-change:volume', (v) => events.push(v));
    await client.connect(5, 20);

    const cmd1 = client.command('get_property', 'pause');
    const cmd2 = client.command('get_property', 'mute');

    // Sticky chunk: two responses + one event in a single packet, plus first half of next JSON line
    serverSock!.write(
      `${JSON.stringify({ request_id: 1, error: 'success', data: false })}\n` +
        `${JSON.stringify({ event: 'property-change', name: 'volume', data: 85 })}\n` +
        `${JSON.stringify({ request_id: 2, error: 'success', data: true }).slice(0, 12)}`
    );
    await expect(cmd1).resolves.toBe(false);
    expect(events).toEqual([85]);

    // Second half completes cmd2
    serverSock!.write(`${JSON.stringify({ request_id: 2, error: 'success', data: true }).slice(12)}\n`);
    await expect(cmd2).resolves.toBe(true);
    client.disconnect();
  });

  it('rejects command on 10s timeout and clears pendingRequests', async () => {
    const p = socketPath('timeout');
    const server = createServer((sock) => {
      sock.on('data', () => {});
    });
    servers.push(server);
    await listen(server, p);

    const client = new MpvIpcClient(p);
    await client.connect(5, 20);

    vi.useFakeTimers();
    try {
      const pending = client.command('get_property', 'duration');
      const assertion = expect(pending).rejects.toThrow(/timeout after 10s/);
      await vi.advanceTimersByTimeAsync(10000);
      await assertion;
      expect((client as unknown as { pendingRequests: Map<number, unknown> }).pendingRequests.size).toBe(0);
    } finally {
      vi.useRealTimers();
      client.disconnect();
    }
  });
});
