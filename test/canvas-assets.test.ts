import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// The canvas self-hosts Excalidraw's fonts (the site CSP blocks its CDN). After an
// Excalidraw upgrade, copy node_modules/@excalidraw/excalidraw/dist/prod/fonts/<family>
// (all but Xiaolai) into web/public/excalidraw/<version>/fonts and bump assetPath.ts.
describe('canvas assets', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join('node_modules', '@excalidraw', 'excalidraw', 'package.json'), 'utf8')) as { version: string };
  const assetPath = fs.readFileSync(path.join('web', 'src', 'canvas', 'assetPath.ts'), 'utf8');

  it('asset path names the installed Excalidraw version', () => {
    expect(assetPath).toContain(`EXCALIDRAW_VERSION = '${pkg.version}'`);
  });

  it('self-hosts every font file Excalidraw references (except the CJK fallback)', () => {
    const src = path.join('node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts');
    const dst = path.join('web', 'public', 'excalidraw', pkg.version, 'fonts');
    for (const family of fs.readdirSync(src)) {
      if (family === 'Xiaolai' || family === 'Assistant') continue; // CJK fallback (12 MB) / UI font bundled via CSS
      for (const file of fs.readdirSync(path.join(src, family))) {
        expect(fs.existsSync(path.join(dst, family, file)), `${family}/${file}`).toBe(true);
      }
    }
  });
});
