import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import zlib from 'node:zlib';
import { aiFromBytes, aiFromText, aiVerdict, generatorSized } from '../src/lib/ai';
import { gate } from '../server/relevance';
import { topicFor } from '../src/lib/categories';

/** Insert a PNG tEXt chunk after IHDR (how A1111 stores "parameters"). */
function withPngText(png: Buffer, key: string, value: string): Buffer {
  const data = Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]);
  const type = Buffer.from('tEXt');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])) >>> 0);
  const ihdrEnd = 8 + 4 + 4 + 13 + 4;
  return Buffer.concat([png.subarray(0, ihdrEnd), len, type, data, crc, png.subarray(ihdrEnd)]);
}

const base = () => sharp({ create: { width: 64, height: 64, channels: 3, background: '#7a9' } });

describe('AI evidence in text', () => {
  it.each([
    'Neon city at night #aiart',
    'Made with Midjourney v6',
    'Generated with Stable Diffusion XL',
    'portrait, DALL-E 3',
    'An AI-generated castle',
    'Concept piece #midjourney #nijijourney',
    'Rendered with FLUX #fluxai',
  ])('flags: %s', (s) => expect(aiFromText(s).length).toBeGreaterThan(0));

  it.each([
    'Painted with acrylics on linen',
    'Thai art market in Chiang Mai',
    'Rain on the window, said nobody',
    'Brain scan, 1987',
    'Inktober day 4 prompt: dragon',
    'Hand lettering for a shop sign',
  ])('leaves alone: %s', (s) => expect(aiFromText(s)).toEqual([]));

  it('reads source tags (Danbooru meta)', () => expect(aiFromText('', ['ai-generated'])).toEqual(['tag:ai-generated']));
});

describe('AI evidence in files', () => {
  it('finds Stable Diffusion parameters in a PNG text chunk', async () => {
    const png = withPngText(await base().png().toBuffer(), 'parameters', 'masterpiece, castle\nNegative prompt: blurry\nSteps: 30, Sampler: Euler a, CFG scale: 7, Seed: 1');
    const r = aiFromBytes(png);
    expect(r.signals).toContain('sd params: negative prompt');
    expect(r.signals).toContain('sd params: steps/cfg');
  });

  it('finds the IPTC "trained algorithmic media" digital source type in XMP', async () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>`;
    const jpg = await base().jpeg().withXmp(xmp).toBuffer();
    expect(aiFromBytes(jpg).signals).toContain('c2pa/iptc: trained algorithmic media');
  });

  it('recognises camera EXIF and finds no AI in a plain photo', async () => {
    const jpg = await base().jpeg().withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5' } }).toBuffer();
    const r = aiFromBytes(jpg);
    expect(r.camera).toBe(true);
    expect(r.signals).toEqual([]);
  });

  it('an untouched PNG has no evidence either way', async () => {
    const r = aiFromBytes(await base().png().toBuffer());
    expect(r).toEqual({ signals: [], camera: false });
  });
});

describe('verdict', () => {
  it('strong evidence wins', () => expect(aiVerdict({ text: '#aiart', camera: true }).verdict).toBe('ai'));
  it('generator-sized with nothing else is only "likely"', () => expect(aiVerdict({ width: 1024, height: 1024 }).verdict).toBe('likely'));
  it('camera EXIF outweighs a generator size', () => expect(aiVerdict({ width: 1024, height: 1024, camera: true }).verdict).toBe('camera'));
  it('ordinary sizes say nothing', () => {
    expect(generatorSized(4032, 3024)).toBe(false);
    expect(aiVerdict({ width: 4032, height: 3024 }).verdict).toBe('unknown');
  });
});

describe('gate with the AI filter', () => {
  const art = topicFor('Art')!;
  const item = (title: string, extra: Record<string, unknown> = {}) =>
    ({ id: title, source: 'wikimedia', sourceName: 'W', nativeId: title, title, license: '', pageUrl: '', thumbUrl: `https://x.org/${encodeURIComponent(title)}.jpg`, fullUrl: `https://x.org/${encodeURIComponent(title)}.jpg`, tags: [], width: 2400, height: 1600, ...extra }) as any;

  it('hides AI images when asked, and says why', () => {
    const r = gate([item('Oil painting of a harbour'), item('Dreamy painting #midjourney')], { topic: art, query: 'Art', hideAi: true });
    expect(r.kept.map((x) => x.title)).toEqual(['Oil painting of a harbour']);
    expect(r.dropped.ai).toBe(1);
  });

  it('shows them otherwise, marked', () => {
    const r = gate([item('Dreamy painting #midjourney')], { topic: art, query: 'Art' });
    expect(r.kept[0].ai).toBe('ai');
  });

  it('uses evidence the quality probe found in the file', () => {
    const r = gate([item('Harbour painting', { quality: { score: 80, tags: [], ai: { verdict: 'ai', signals: ['generator: Midjourney'] } } })], { topic: art, query: 'Art', hideAi: true });
    expect(r.dropped.ai).toBe(1);
  });

  it('ranks strongly on-topic, high-quality images first', () => {
    const web = topicFor('Web design')!;
    const r = gate(
      [
        item('A website', { source: 'flickr' }),
        item('Landing page and homepage redesign, responsive design for a website', { source: 'mastodon', quality: { score: 90, tags: [] } }),
      ],
      { topic: web, query: 'Web design' },
    );
    expect(r.kept[0].source).toBe('mastodon');
  });
});
