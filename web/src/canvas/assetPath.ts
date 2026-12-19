/**
 * Excalidraw fetches its fonts from EXCALIDRAW_ASSET_PATH (else a CDN, which the
 * site's CSP blocks). They are self-hosted, per version, from web/public:
 * web/public/excalidraw/<version>/fonts/… → /_/excalidraw/<version>/fonts/….
 * Imported before @excalidraw/excalidraw so it is set when the fonts register.
 */
export const EXCALIDRAW_VERSION = '0.18.1';

const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/_/';
window.EXCALIDRAW_ASSET_PATH = `${base.replace(/\/?$/, '/')}excalidraw/${EXCALIDRAW_VERSION}/`;

/*
 * Excalidraw always appends a CDN copy (esm.sh) to every font's src list. The CSP
 * (font-src → default-src 'self') blocks it anyway, but Chrome reports each one as
 * a violation as soon as the FontFace is registered: ~200 console errors per open.
 * Drop the CDN entries so only the self-hosted URL remains.
 */
const CDN = /^\s*url\(\s*["']?https:\/\/esm\.sh\//;
const NativeFontFace = window.FontFace;
if (NativeFontFace && !(NativeFontFace as unknown as { ocSelfHosted?: boolean }).ocSelfHosted) {
  class SelfHostedFontFace extends NativeFontFace {
    static ocSelfHosted = true;
    constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      if (typeof source === 'string' && source.includes('esm.sh')) {
        const kept = source.split(/,\s*(?=url\()/).filter((s) => !CDN.test(s));
        if (kept.length) source = kept.join(', ');
      }
      super(family, source, descriptors);
    }
  }
  window.FontFace = SelfHostedFontFace;
}
