import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRO_FEATURES } from '../../src/shared/license';
import { PROVIDER_CAPABILITIES } from '../../src/shared/source-capabilities';

const ROOT = resolve(__dirname, '..', '..');

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe('architecture invariants (PRODUCT-PRINCIPLES & AGENTS)', () => {
  it('enforces SETTINGS.GET bare-value contract across renderer code (no getSettings()?.data)', () => {
    const files = collectSourceFiles(join(ROOT, 'src', 'renderer'));
    const offenders: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (/getSettings\([^)]*\)\s*\??\.data\b/.test(content)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps main entry decoupled from L3 shutdown hooks via LifecycleRegistry', () => {
    const mainEntry = readFileSync(join(ROOT, 'src', 'main', 'index.ts'), 'utf8');
    expect(mainEntry).toContain('runShutdownHooks');
    for (const forbidden of [
      'cleanupLxMusic',
      'stopDlnaRelay',
      'pauseActiveDownloads',
      'cancelMusicSpectrum',
      'interruptActiveScanJobs',
    ]) {
      expect(mainEntry).not.toContain(forbidden);
    }
  });

  it('keeps src/main/ipc/index.ts <= 400 lines and every IPC registrar <= 750 lines', () => {
    const ipcDir = join(ROOT, 'src', 'main', 'ipc');
    const ipcIndex = readFileSync(join(ipcDir, 'index.ts'), 'utf8');
    expect(ipcIndex.split('\n').length).toBeLessThanOrEqual(400);

    for (const entry of readdirSync(ipcDir)) {
      if (!entry.endsWith('.ts')) continue;
      const lines = readFileSync(join(ipcDir, entry), 'utf8').split('\n').length;
      expect(lines, `${entry} exceeded 750 lines`).toBeLessThanOrEqual(750);
    }
  });

  it('keeps dead music rail branch out of Navigation sidebar', () => {
    const nav = readFileSync(
      join(ROOT, 'src', 'renderer', 'components', 'Navigation', 'index.tsx'),
      'utf8'
    );
    expect(nav).not.toContain("const rail = mode === 'music'");
  });

  it('preserves Free vs Pro boundary (6 basic features free, subsonic split cleanly)', () => {
    const proIds = Object.keys(PRO_FEATURES);
    expect(proIds).toContain('subsonic');
    expect(proIds).not.toContain('subsonic-and-custom-music');
    for (const freeFeature of [
      'custom-shortcuts',
      'compact-mode',
      'desk-lyrics',
      'audio-only',
      'safe-delete',
      'metadata-editor',
    ]) {
      expect(proIds).not.toContain(freeFeature);
    }
  });

  it('keeps lx-music as default-OFF opt-in extension', () => {
    const lxMgr = readFileSync(
      join(ROOT, 'src', 'main', 'modules', 'lx-music', 'lx-source-manager.ts'),
      'utf8'
    );
    expect(lxMgr).toContain('private enabled = false;');
    expect(lxMgr).not.toContain('private enabled = true;');

    const settingsIndex = readFileSync(
      join(ROOT, 'src', 'renderer', 'pages', 'Settings', 'index.tsx'),
      'utf8'
    );
    expect(settingsIndex).not.toContain('洛雪');
  });

  it('locks Electron 28.3.3, software decode default (--hwdec=no), and mpv stdio draining', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      devDependencies?: Record<string, string>;
    };
    expect(pkg.devDependencies?.electron).toBe('28.3.3');

    const mpvProc = readFileSync(
      join(ROOT, 'src', 'main', 'modules', 'player-core', 'mpv-process.ts'),
      'utf8'
    );
    expect(mpvProc).toContain("`--hwdec=${options?.hwdec || 'no'}`");
    expect(mpvProc).toContain("this.process.stdout?.on('data'");
    expect(mpvProc).toContain("this.process.stderr?.on('data'");
  });

  it('keeps L1 provider capabilities aligned with PRO_FEATURES', () => {
    for (const cap of Object.values(PROVIDER_CAPABILITIES)) {
      if (cap.requiresPro !== null) {
        expect(PRO_FEATURES).toHaveProperty(cap.requiresPro);
      }
    }
  });

  it('keeps src/renderer/App.tsx as a slim shell (<= 200 lines)', () => {
    const appEntry = readFileSync(join(ROOT, 'src', 'renderer', 'App.tsx'), 'utf8');
    const lineCount = appEntry.split('\n').length;
    expect(lineCount).toBeLessThanOrEqual(200);
  });

  it('keeps product constitution and core ADRs indexed in AGENTS.md', () => {
    const requiredDocs = [
      'docs/PRODUCT-PRINCIPLES.md',
      'docs/decisions/0010-playback-session-state-machine.md',
      'docs/decisions/0011-source-capability-contract.md',
    ];
    for (const rel of requiredDocs) {
      expect(existsSync(join(ROOT, rel))).toBe(true);
    }
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('docs/PRODUCT-PRINCIPLES.md');
    expect(agents).toContain('0010');
    expect(agents).toContain('0011');
  });

  it('ensures desktop app icons include alpha transparency (no opaque square tiles)', () => {
    const iconFiles = [
      join(ROOT, 'build', 'icon.png'),
      join(ROOT, 'resources', 'icon.png'),
      ...readdirSync(join(ROOT, 'build', 'icons'))
        .filter((f) => f.endsWith('.png'))
        .map((f) => join(ROOT, 'build', 'icons', f)),
    ];
    expect(iconFiles.length).toBeGreaterThanOrEqual(9);
    for (const file of iconFiles) {
      const buf = readFileSync(file);
      expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
      const colorType = buf[25];
      expect(colorType, `${file} must be RGBA (colorType 6) for transparent rounded corners`).toBe(6);
    }
  });
});
