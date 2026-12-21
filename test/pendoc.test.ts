import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { guardLoops, penDoc } from '../web/src/pendoc';
import { asUpload, fileKind, parseTable } from '../web/src/filetypes';

const run = (code: string, max = 5000) => {
  let n = 0;
  const box = { out: undefined as unknown, __oc: () => { if (++n > max) throw new Error('stopped'); } };
  vm.runInNewContext(guardLoops(code), box);
  return { out: box.out, n };
};
describe('loop guard', () => {
  it('stops loops that never end', () => {
    for (const c of ['while (true) {}', 'for (;;) { out = 1 }', 'do { out = 2 } while (true)', 'while(/* ) */ ")" ) { }']) expect(() => run(c), c).toThrow('stopped');
  });
  it('changes nothing about code that ends', () => {
    expect(run('let s = 0; for (let i = 0; i < 5; i++) { s += i } out = s').out).toBe(10);
    expect(run('let s = ""; for (const c of "a)b") { s += c + "for (x) {" } out = s').out).toBe('afor (x) {)for (x) {bfor (x) {');
    expect(run('const r = /while(x) {/.test("whilex {"); out = r').out).toBe(true);
    expect(run('const o = { do: 1, for: 2 }; out = o.do + o.for').out).toBe(3);
    expect(run('// while (1) {\nout = `for (;;) { ${[1, 2].map((x) => `${x}`).join("")} }`').out).toBe('for (;;) { 12 }');
    expect(run('let i = 0; do i++; while (i < 3); out = i').out).toBe(3);
  });
});
describe('pen document', () => {
  it('code can’t close its own script element', () => {
    const d = penDoc({ kind: 'web', html: '<p>x</p>', css: '', js: 'const s = "</script><b>";' });
    expect(d.match(/<\/script>/g)).toHaveLength(2);
    const g = penDoc({ kind: 'shader', html: '', css: '', js: '// </script><img onerror=1>' });
    expect(g.match(/<\/script>/g)).toHaveLength(2);
    expect(g).not.toContain('<img');
  });
});
describe('board files', () => {
  it('knows files by type and name', () => {
    expect(fileKind({ filename: 'a.png', mimetype: 'image/png' })).toBe('image');
    expect(fileKind({ filename: 'x', originalFilename: 'main.rs', mimetype: 'text/plain' })).toBe('code');
    expect(fileKind({ filename: 'x', originalFilename: 'data.csv', mimetype: 'text/plain' })).toBe('table');
    expect(fileKind({ filename: 'x', originalFilename: 'chair.glb', mimetype: 'model/gltf-binary' })).toBe('model');
  });
  it('sends code, web pages and SVG as plain text, and refuses what boards don’t take', () => {
    for (const [n, t] of [['a.html', 'text/html'], ['b.svg', 'image/svg+xml'], ['c.py', ''], ['d.js', 'text/javascript']]) expect(asUpload(new File(['x'], n, { type: t }))?.type, n).toBe('text/plain');
    expect(asUpload(new File(['x'], 'setup.exe', { type: 'application/x-msdownload' }))).toBeNull();
  });
  it('reads quoted CSV', () => {
    expect(parseTable('a,b\n"x, y","say ""hi"""\r\n1,', ',')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['1', '']]);
  });
});
