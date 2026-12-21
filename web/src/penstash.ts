/** Code on its way into a new pen (a board file, a remix). In memory: it's one tap away from its page. */
export interface PenCode {
  title: string;
  kind: 'web' | 'shader';
  html: string;
  css: string;
  js: string;
  parent?: string;
}
let next: PenCode | null = null;
export const stashPen = (p: PenCode) => void (next = p);
export const takePen = () => {
  const p = next;
  next = null;
  return p;
};
