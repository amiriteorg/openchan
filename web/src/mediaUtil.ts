/* Shared by the grid's moving tiles and the viewer's player. */

export const HLS_TYPE = /mpegurl/i;
export const isHlsUrl = (url: string, type?: string) => HLS_TYPE.test(type ?? '') || /\.m3u8(\?|&|$)|%2Em3u8/i.test(url);
/** containers browsers can't open: the relay converts them while they stream */
export const NEEDS_CONVERT = /x-matroska|x-msvideo|x-flv|x-ms-wmv|x-ms-asf|video\/mpeg|3gpp|x-m4v-unknown/i;

export const fmtDur = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

type HlsCtor = (typeof import('hls.js'))['default'];
let hlsLib: Promise<HlsCtor> | null = null;
/** the full build: newer PeerTube keeps the sound in an audio track of its own, and subtitles ride along */
export const loadHls = () => (hlsLib ??= import('hls.js').then((m) => m.default));

type MSCtor = typeof MediaSource;
export const mediaSourceCtor = () =>
  ((window as unknown as { ManagedMediaSource?: MSCtor }).ManagedMediaSource ?? window.MediaSource) as MSCtor | undefined;

/**
 * A converted stream (fragmented MP4 of unknown length) can't be seeked by bytes, and
 * Safari won't play a file it can't fetch in ranges. So it is fed to the element through
 * Media Source (ManagedMediaSource on iPhone) as it arrives; elsewhere, plain src.
 */
export function playConverted(v: HTMLVideoElement, url: string, onFail: () => void, seconds?: number): () => void {
  const MS = mediaSourceCtor();
  const ctl = new AbortController();
  if (!MS) {
    v.src = url;
    return () => ctl.abort();
  }
  const ms = new MS();
  // ManagedMediaSource needs remote playback (AirPlay) off, or it won't attach
  (v as HTMLVideoElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
  const objUrl = URL.createObjectURL(ms);
  v.src = objUrl;
  ms.addEventListener(
    'sourceopen',
    async () => {
      try {
        // the length the source told us: the timeline reads right while it converts
        if (seconds && seconds > 0) {
          try {
            ms.duration = seconds;
          } catch {
            /* not allowed here: it shows once the stream ends */
          }
        }
        const res = await fetch(url, { signal: ctl.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reader = res.body.getReader();
        let sb: SourceBuffer | null = null;
        let head = new Uint8Array(0);
        const append = (chunk: Uint8Array) =>
          new Promise<void>((ok, bad) => {
            const go = () => {
              try {
                sb!.addEventListener('updateend', () => ok(), { once: true });
                sb!.appendBuffer(chunk as BufferSource);
              } catch (e) {
                // full: drop what's already been watched, then try again
                if ((e as DOMException).name === 'QuotaExceededError' && v.currentTime > 12) {
                  sb!.addEventListener('updateend', go, { once: true });
                  sb!.remove(0, v.currentTime - 10);
                } else bad(e);
              }
            };
            go();
          });
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!sb) {
            // the codecs come from the first bytes (the init segment): audio only if there is any
            const merged = new Uint8Array(head.length + value.length);
            merged.set(head);
            merged.set(value, head.length);
            head = merged;
            if (head.length < 4096) continue;
            const audio = new TextDecoder('latin1').decode(head.subarray(0, 65536)).includes('mp4a');
            sb = ms.addSourceBuffer(`video/mp4; codecs="avc1.640028${audio ? ', mp4a.40.2' : ''}"`);
            await append(head);
            continue;
          }
          await append(value);
        }
        if (!sb && head.length) {
          sb = ms.addSourceBuffer('video/mp4; codecs="avc1.640028, mp4a.40.2"');
          await append(head);
        }
        if (ms.readyState === 'open') ms.endOfStream();
      } catch {
        if (!ctl.signal.aborted) onFail();
      }
    },
    { once: true },
  );
  return () => {
    ctl.abort();
    URL.revokeObjectURL(objUrl);
  };
}
