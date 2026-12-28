import { dhashOf } from './dhash';

/** Fingerprints loaded tiles away from the main thread: decoding one there cost a scroll 5–20 ms (see visualdup.ts). */
const canvas = new OffscreenCanvas(9, 8);
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
let chain = Promise.resolve();

async function hash(url: string): Promise<string | null> {
  // the picture the page just loaded: from the browser's cache
  const res = await fetch(url, { cache: 'force-cache' });
  if (!res.ok) return null;
  const bmp = await createImageBitmap(await res.blob());
  ctx.clearRect(0, 0, 9, 8);
  ctx.drawImage(bmp, 0, 0, 9, 8);
  bmp.close();
  return dhashOf(ctx.getImageData(0, 0, 9, 8).data)?.toString(16) ?? null;
}

self.onmessage = (e: MessageEvent<{ id: number; url: string }>) => {
  const { id, url } = e.data;
  chain = chain.then(async () => self.postMessage({ id, h: await hash(url).catch(() => null) }));
};
