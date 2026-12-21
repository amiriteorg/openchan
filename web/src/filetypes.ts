import type { ChanFile } from './api';

/** What a board file is, by its type and name, and how the app shows it. */
export type FileKind = 'image' | 'video' | 'audio' | 'code' | 'text' | 'table' | 'pdf' | 'model' | 'font' | 'other';

const CODE = /\.(m?[jt]sx?|cjs|json5?|html?|css|s[ac]ss|less|py|rb|rs|go|c|h|cc|cpp|hpp|cs|java|kt|swift|php|lua|pl|r|jl|hs|ml|ex|exs|erl|clj|scala|dart|sh|bash|zsh|fish|ps1|bat|sql|ya?ml|toml|ini|cfg|conf|xml|svg|glsl|frag|vert|wgsl|hlsl|vue|svelte|diff|patch|asm|s|zig|nim|v|sol|dockerfile|makefile|cmake|gradle|proto|graphql|tex)$/i;
const TEXT = /\.(txt|md|markdown|log|srt|vtt|nfo|rst|org)$/i;
const TABLE = /\.(csv|tsv)$/i;

export function fileKind(f: Pick<ChanFile, 'mimetype' | 'originalFilename' | 'filename'>): FileKind {
  const type = f.mimetype ?? '';
  const name = f.originalFilename || f.filename || '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (type.startsWith('model/') || /\.(glb|stl)$/i.test(name)) return 'model';
  if (type.startsWith('font/') || /\.(ttf|otf|woff2)$/i.test(name)) return 'font';
  if (TABLE.test(name)) return 'table';
  if (CODE.test(name) || /^(dockerfile|makefile)$/i.test(name)) return 'code';
  if (type.startsWith('text/') || TEXT.test(name)) return 'text';
  return type ? 'other' : 'image';
}

/** For the file picker: everything a board takes. */
export const UPLOAD_ACCEPT = 'image/*,video/*,audio/*,.pdf,.txt,.md,.csv,.tsv,.log,.json,.js,.ts,.tsx,.jsx,.html,.css,.py,.rs,.go,.c,.h,.cpp,.java,.kt,.swift,.rb,.php,.sh,.sql,.yml,.yaml,.toml,.xml,.svg,.glsl,.frag,.diff,.glb,.stl,.ttf,.otf,.woff2';

/**
 * A picked file as the board wants it, or null when it takes no such thing. Browsers call
 * code all sorts of types (or none): it goes up as plain text, which is also how it's served.
 */
export function asUpload(f: File): File | null {
  // an SVG is a program as much as a picture: it goes up as code, and the viewer draws it safely
  const k = fileKind({ filename: f.name, mimetype: f.type === 'image/svg+xml' ? 'text/plain' : f.type || 'application/octet-stream' });
  if (k === 'image' || k === 'video' || k === 'audio') return f;
  const type =
    k === 'code' || k === 'text' || k === 'table' ? 'text/plain'
    : k === 'pdf' ? 'application/pdf'
    : k === 'model' ? (/\.stl$/i.test(f.name) ? 'model/stl' : 'model/gltf-binary')
    : k === 'font' ? `font/${f.name.split('.').pop()!.toLowerCase()}`
    : null;
  return type ? new File([f], f.name, { type }) : null;
}

/** CSV with quoted cells; the first row is the head. */
export function parseTable(text: string, sep: string, max = 1000): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) (row.push(cell), (cell = ''));
    else if (c === '\n') (row.push(cell.replace(/\r$/, '')), rows.push(row), (row = []), (cell = ''));
    else cell += c;
  }
  if ((cell || row.length) && rows.length < max) rows.push([...row, cell]);
  return rows;
}
