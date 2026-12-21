import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';

process.env.OPENCHAN_DATA_DIR ??= path.join(os.tmpdir(), `oc-stream-${process.pid}`);
const { guessType, rewritePlaylist, signStream, streamPath } = await import('../server/stream');

const unwrap = (p: string) => new URLSearchParams(p.split('?')[1]);

describe('stream relay', () => {
  it('signs addresses: same address, same signature; any change breaks it', () => {
    const a = signStream('https://example.org/v.mp4');
    expect(a).toHaveLength(22);
    expect(signStream('https://example.org/v.mp4')).toBe(a);
    expect(signStream('https://example.org/v.mp4?x=1')).not.toBe(a);
  });

  it('streamPath carries the address, its signature and the referer', () => {
    const p = unwrap(streamPath('https://cdn.example/a.webm', 'https://example.org/page'));
    expect(p.get('url')).toBe('https://cdn.example/a.webm');
    expect(p.get('sig')).toBe(signStream('https://cdn.example/a.webm'));
    expect(p.get('ref')).toBe('https://example.org/page');
  });

  it('rewrites every URI in an HLS playlist through the relay, signed', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin",IV=0x1',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:4.0,',
      'seg-1.m4s',
      '#EXTINF:4.0,',
      'https://other.example/abs/seg-2.m4s',
      '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://fairplay"',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const out = rewritePlaylist(text, 'https://video.example/hls/720/index.m3u8', 'https://video.example/watch/1').split('\n');
    const key = out[2].match(/URI="([^"]+)"/)![1];
    expect(unwrap(key).get('url')).toBe('https://video.example/hls/720/keys/k1.bin');
    expect(unwrap(key).get('sig')).toBe(signStream('https://video.example/hls/720/keys/k1.bin'));
    expect(unwrap(out[3].match(/URI="([^"]+)"/)![1]).get('url')).toBe('https://video.example/hls/720/init.mp4');
    expect(unwrap(out[5]).get('url')).toBe('https://video.example/hls/720/seg-1.m4s');
    expect(unwrap(out[7]).get('url')).toBe('https://other.example/abs/seg-2.m4s');
    // not http(s): left alone
    expect(out[8]).toContain('skd://fairplay');
    expect(out[0]).toBe('#EXTM3U');
    expect(out.at(-1)).toBe('#EXT-X-ENDLIST');
  });

  it('guesses a type from the file name when the source says octet-stream', () => {
    expect(guessType('/a/b.webm')).toBe('video/webm');
    expect(guessType('/clip.MKV')).toBe('video/x-matroska');
    expect(guessType('/x.gif')).toBe('image/gif');
    expect(guessType('/subs/en.vtt')).toBe('text/vtt');
    expect(guessType('/noext')).toBe('application/octet-stream');
  });
});
