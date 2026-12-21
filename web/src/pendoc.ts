import type { PenCode } from './penstash';

/*
 * The document a pen runs as. It's handed to /api/pen/frame (server/pens.ts), whose own
 * policy keeps it off this origin and off the network.
 */

/**
 * Puts a check at the top of every loop's body, so `while (true)` stops with a message
 * instead of freezing the tab. Walks the code past strings, comments, templates and
 * regular expressions; a loop without braces is left as it is.
 */
export function guardLoops(js: string): string {
  let out = '';
  let i = 0;
  let last = '';
  const n = js.length;
  const skipString = (q: string) => {
    let j = i + 1;
    while (j < n && js[j] !== q) {
      if (js[j] === '\\') j++;
      else if (q === '`' && js[j] === '$' && js[j + 1] === '{') {
        // code inside a template is copied as it is
        let depth = 1;
        j += 2;
        while (j < n && depth) {
          if (js[j] === '{') depth++;
          else if (js[j] === '}') depth--;
          j++;
        }
        continue;
      }
      j++;
    }
    return Math.min(n, j + 1);
  };
  const skipPlain = (): number | null => {
    const c = js[i];
    if (c === '"' || c === "'" || c === '`') return skipString(c);
    if (c === '/' && js[i + 1] === '/') return js.indexOf('\n', i) < 0 ? n : js.indexOf('\n', i);
    if (c === '/' && js[i + 1] === '*') return js.indexOf('*/', i) < 0 ? n : js.indexOf('*/', i) + 2;
    // a slash after an operator or an opening bracket starts a regular expression
    if (c === '/' && (!last || /[=([{,;:!&|?+\-*%~^<>]/.test(last))) {
      let j = i + 1;
      let set = false;
      while (j < n && js[j] !== '\n' && (set || js[j] !== '/')) {
        if (js[j] === '\\') j++;
        else if (js[j] === '[') set = true;
        else if (js[j] === ']') set = false;
        j++;
      }
      return Math.min(n, j + 1);
    }
    return null;
  };
  const copy = (to: number) => {
    out += js.slice(i, to);
    const t = js.slice(i, to).trimEnd();
    if (t) last = t[t.length - 1];
    i = to;
  };
  while (i < n) {
    const s = skipPlain();
    if (s !== null) {
      const comment = js[i] === '/' && (js[i + 1] === '/' || js[i + 1] === '*');
      const was = last;
      copy(s);
      if (comment) last = was;
      continue;
    }
    const m = /[\w$.]/.test(js[i - 1] ?? '') ? null : /^(for|while|do)\b/.exec(js.slice(i, i + 6));
    if (!m) {
      copy(i + 1);
      continue;
    }
    copy(i + m[1].length);
    if (m[1] !== 'do') {
      const w = /^\s*(await\s*)?/.exec(js.slice(i))!;
      copy(i + w[0].length);
      if (js[i] !== '(') continue;
      let depth = 0;
      do {
        const p = skipPlain();
        if (p !== null) {
          copy(p);
          continue;
        }
        if (js[i] === '(') depth++;
        else if (js[i] === ')') depth--;
        copy(i + 1);
      } while (i < n && depth);
    }
    const sp = /^\s*/.exec(js.slice(i))!;
    copy(i + sp[0].length);
    if (js[i] === '{') {
      copy(i + 1);
      out += '__oc();';
    }
  }
  return out;
}

const RUNTIME = `(() => {
  const say = (level, args) => { try { parent.postMessage({ oc: 'log', level, text: args.map((a) => { if (typeof a === 'string') return a; if (a instanceof Error) return a.message; try { return JSON.stringify(a); } catch { return String(a); } }).join(' ').slice(0, 2000) }, '*'); } catch {} };
  for (const k of ['log', 'info', 'warn', 'error']) { const real = console[k]; console[k] = (...a) => { real.apply(console, a); say(k, a); }; }
  // Safari names no error from a page without an origin
  addEventListener('error', (e) => (e.error && e.error.said) || (/^Script error/.test(e.message) ? say('error', ['The script stopped with an error (Safari doesn’t say which)']) : say('error', [e.message + (e.lineno ? ' (line ' + e.lineno + ')' : '')])));
  addEventListener('unhandledrejection', (e) => say('error', [e.reason && e.reason.message || String(e.reason)]));
  let from = 0, n = 0;
  window.__oc = () => { if ((++n & 1023) !== 0) return; const now = performance.now(); if (!from) { from = now; setTimeout(() => { from = 0; }, 0); } else if (now - from > 2500) { from = 0; const m = 'Stopped: a loop ran for more than 2.5 seconds'; say('error', [m]); throw Object.assign(new Error(m), { said: 1 }); } };
})();`;

/** Ends a script element early if left in: "</script" inside code is written so it can't. */
const inScript = (s: string) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

const SHADER = `const cv = document.querySelector('canvas');
const gl = cv.getContext('webgl2') || cv.getContext('webgl');
if (!gl) throw new Error('This browser has no WebGL');
const two = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
const src = SRC;
const toy = /\\bmainImage\\s*\\(/.test(src);
const head = (two ? '#version 300 es\\n' : '') + 'precision highp float;\\nuniform vec2 u_resolution; uniform float u_time; uniform vec2 u_mouse;\\n' + (two ? 'out vec4 oc_color;\\n#define gl_FragColor oc_color\\n#define texture2D texture\\n' : '')
  + (toy ? '#define iResolution vec3(u_resolution, 1.0)\\n#define iTime u_time\\n#define iMouse vec4(u_mouse, 0.0, 0.0)\\n' : '');
const clean = src.replace(/^\\s*#version.*$/m, '').replace(/^\\s*precision\\s+\\w+\\s+float\\s*;/m, '').replace(/^\\s*uniform\\s+\\w+\\s+u_(resolution|time|mouse)\\s*;/gm, '').replace(/^\\s*out\\s+vec4\\s+(\\w+)\\s*;/m, two ? '#define $1 oc_color' : '');
const make = (type, code) => { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const off = head.split('\\n').length - 1; throw new Error(gl.getShaderInfoLog(s).replace(/ERROR: \\d+:(\\d+)/g, (_, l) => 'line ' + Math.max(1, l - off))); } return s; };
const pr = gl.createProgram();
gl.attachShader(pr, make(gl.VERTEX_SHADER, (two ? '#version 300 es\\nin' : 'attribute') + ' vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'));
gl.attachShader(pr, make(gl.FRAGMENT_SHADER, head + clean + (toy ? '\\nvoid main() { vec4 c = vec4(0.0, 0.0, 0.0, 1.0); mainImage(c, gl_FragCoord.xy); gl_FragColor = vec4(c.rgb, 1.0); }' : '')));
gl.linkProgram(pr); gl.useProgram(pr);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const at = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
const u = (n) => gl.getUniformLocation(pr, n), R = u('u_resolution'), T = u('u_time'), M = u('u_mouse');
let mx = 0, my = 0;
addEventListener('pointermove', (e) => { mx = e.clientX * k; my = (innerHeight - e.clientY) * k; });
let k = 1; const fit = () => { k = Math.min(devicePixelRatio || 1, 1.5); cv.width = Math.max(1, innerWidth * k); cv.height = Math.max(1, innerHeight * k); gl.viewport(0, 0, cv.width, cv.height); };
addEventListener('resize', fit); fit();
const t0 = performance.now();
(function draw() { gl.uniform2f(R, cv.width, cv.height); gl.uniform1f(T, (performance.now() - t0) / 1000); gl.uniform2f(M, mx, my); gl.drawArrays(gl.TRIANGLES, 0, 3); requestAnimationFrame(draw); })();`;

export function penDoc(p: Pick<PenCode, 'kind' | 'html' | 'css' | 'js'>): string {
  const top = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${RUNTIME}</script>`;
  if (p.kind === 'shader') {
    // the source goes in as a string: whatever it holds, it's only ever handed to the GPU
    const src = JSON.stringify(p.js).replace(/</g, '\\u003c');
    return `${top}<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100%;height:100%}</style></head><body><canvas></canvas><script type="module">${SHADER.replace('SRC', () => src)}</script></body></html>`;
  }
  const module = /^\s*(import|export)\b|^\s*await\b/m.test(p.js);
  return `${top}<style>${p.css.replace(/<\/(style)/gi, '<\\/$1')}</style></head><body>${p.html}\n<script${module ? ' type="module"' : ''}>${inScript(guardLoops(p.js))}</script></body></html>`;
}
