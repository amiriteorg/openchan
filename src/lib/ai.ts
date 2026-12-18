/**
 * AI-generated image detection, from evidence that doesn't need a model:
 *
 *  1. embedded metadata (strong): C2PA / IPTC "trainedAlgorithmicMedia" or
 *     "compositeSynthetic", generator names in EXIF/XMP, Stable Diffusion /
 *     ComfyUI / NovelAI prompt data in PNG text chunks
 *  2. what the poster or source says (strong): #aiart, #midjourney,
 *     "AI generated", Danbooru's ai-generated meta tag…
 *  3. shape (weak): exact default sizes of popular generators, only counted
 *     when nothing else (like camera EXIF) says otherwise
 *
 * Camera EXIF (Make/Model of a real camera or phone) is evidence against.
 * Verdicts: 'ai' (strong evidence), 'likely' (weak, several hints),
 * 'camera' (camera metadata, no AI evidence), 'unknown'.
 */

export type AiVerdict = 'ai' | 'likely' | 'camera' | 'unknown';
export interface AiResult {
  verdict: AiVerdict;
  signals: string[];
}

/* ---------------- text: captions, alt text, tags ---------------- */

const AI_TEXT = new RegExp(
  [
    String.raw`#(ai|aiart|aiartwork|aiartcommunity|aigenerated|aiimage|aiimages|generativeai|genai|midjourney|midjourneyart|midjourneyv\d|nijijourney|stablediffusion|sdxl|dalle\d?|dalle3|firefly|adobefirefly|flux|fluxai|comfyui|leonardoai|ideogram|aiillustration|aiphotography|aidesign|chatgpt|sora|imagen|krea|runwayml)\b`,
    String.raw`\b(ai[- ]generated|generated (with|by|using) (ai|midjourney|dall-?e|stable diffusion|firefly|flux|chatgpt|gemini|imagen)|made (with|using|in) (ai|midjourney|dall-?e|stable diffusion|firefly|flux|chatgpt|gemini)|midjourney|stable diffusion|dall-?e ?\d?|adobe firefly|nano banana|ai art|ai artwork|ai image|ai-assisted|text-to-image)\b`,
  ].join('|'),
  'i',
);

/** Tags some sources attach (Danbooru meta tags, Wallhaven, Openverse…). */
const AI_TAGS = new Set(['ai-generated', 'ai generated', 'ai-assisted', 'ai assisted', 'ai art', 'aiart', 'ai', 'midjourney', 'stable diffusion', 'novelai', 'dall-e']);

export function aiFromText(text: string, tags: string[] = []): string[] {
  const signals: string[] = [];
  const m = text.match(AI_TEXT);
  if (m) signals.push(`text:${m[0].toLowerCase().slice(0, 30)}`);
  const t = tags.map((x) => x.toLowerCase()).find((x) => AI_TAGS.has(x));
  if (t) signals.push(`tag:${t}`);
  return signals;
}

/* ---------------- metadata: bytes of the original file ---------------- */

const STRONG_MARKERS: [string, string][] = [
  ['trainedAlgorithmicMedia', 'c2pa/iptc: trained algorithmic media'],
  ['compositeSynthetic', 'c2pa/iptc: composite synthetic'],
  ['compositeWithTrainedAlgorithmicMedia', 'c2pa/iptc: composite with AI'],
  ['algorithmicMedia', 'iptc: algorithmic media'],
  ['Midjourney', 'generator: Midjourney'],
  ['midjourney', 'generator: Midjourney'],
  ['DALL-E', 'generator: DALL-E'],
  ['DALL·E', 'generator: DALL-E'],
  ['Stable Diffusion', 'generator: Stable Diffusion'],
  ['stable-diffusion', 'generator: Stable Diffusion'],
  ['NovelAI', 'generator: NovelAI'],
  ['ComfyUI', 'generator: ComfyUI'],
  ['Adobe Firefly', 'generator: Adobe Firefly'],
  ['Made with Google AI', 'generator: Google AI'],
  ['Ideogram', 'generator: Ideogram'],
  ['Leonardo.Ai', 'generator: Leonardo'],
  ['black-forest-labs', 'generator: FLUX'],
  ['Negative prompt:', 'sd params: negative prompt'],
  ['Sampler: ', 'sd params: sampler'],
  ['"class_type"', 'comfyui workflow'],
];

const CAMERA_MAKES = /\b(Canon|NIKON|Nikon|SONY|Sony|FUJIFILM|Fujifilm|OLYMPUS|OM Digital|Panasonic|LEICA|Leica|RICOH|PENTAX|Hasselblad|Phase One|SIGMA|Apple|samsung|Samsung|Google|HUAWEI|Xiaomi|OnePlus|motorola|OPPO|vivo|DJI|GoPro|KODAK|Kodak|Minolta|Konica|Mamiya)\b/;

/** Scan the start of a file (EXIF/XMP/PNG text/C2PA live there) for evidence. */
export function aiFromBytes(buf: Uint8Array, exifAscii?: string): { signals: string[]; camera: boolean } {
  const head = Buffer.from(buf.buffer, buf.byteOffset, Math.min(buf.byteLength, 512 * 1024)).toString('latin1');
  const signals: string[] = [];
  for (const [needle, label] of STRONG_MARKERS) {
    if (head.includes(needle) && !signals.includes(label)) signals.push(label);
  }
  // A1111 "parameters" text chunk: "Steps: 30, Sampler: …, CFG scale: …, Seed: …"
  if (/Steps: \d+, Sampler: /.test(head) || /CFG scale: \d/.test(head)) signals.push('sd params: steps/cfg');
  const exif = exifAscii ?? head.slice(0, 64 * 1024);
  const camera = /Exif\0\0|\bExif\b/.test(head) && CAMERA_MAKES.test(exif);
  return { signals: [...new Set(signals)], camera };
}

/* ---------------- shape: default generator sizes ---------------- */

const GENERATOR_SIZES = new Set([
  '512x512', '768x768', '1024x1024', '2048x2048',
  '512x768', '768x512', '640x960', '960x640',
  '1344x768', '768x1344', '1216x832', '832x1216', '1152x896', '896x1152', '1536x640', '640x1536',
  '1456x816', '816x1456', '1232x928', '928x1232', '1792x1024', '1024x1792', '1024x1536', '1536x1024',
  '1408x768', '768x1408', '1200x896', '896x1200',
]);
export const generatorSized = (w?: number, h?: number) => !!w && !!h && GENERATOR_SIZES.has(`${w}x${h}`);

/* ---------------- verdict ---------------- */

export function aiVerdict(input: { text?: string; tags?: string[]; bytesSignals?: string[]; camera?: boolean; width?: number; height?: number }): AiResult {
  const signals = [...(input.bytesSignals ?? []), ...aiFromText(input.text ?? '', input.tags ?? [])];
  if (signals.length) return { verdict: 'ai', signals };
  if (input.camera) return { verdict: 'camera', signals: ['camera exif'] };
  if (generatorSized(input.width, input.height)) return { verdict: 'likely', signals: [`size:${input.width}x${input.height}`] };
  return { verdict: 'unknown', signals: [] };
}

export const isAi = (v: AiVerdict | undefined) => v === 'ai';
