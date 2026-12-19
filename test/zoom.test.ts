import { describe, expect, it } from 'vitest';
import { clampPan, IDENTITY, isZoomed, MAX_ZOOM, pinchTo, zoomAt, type Zoom } from '../web/src/zoom';

// a 400×300 frame centred at (500, 400)
const c = { x: 500, y: 400 };
const W = 400;
const H = 300;
/** where a picture point (relative to the frame centre, unzoomed) lands on screen */
const screen = (z: Zoom, local: { x: number; y: number }) => ({ x: c.x + z.x + z.s * local.x, y: c.y + z.y + z.s * local.y });

describe('viewer zoom', () => {
  it('keeps the point under the cursor fixed while zooming', () => {
    const p = { x: 600, y: 450 };
    const z = zoomAt(IDENTITY, 2, p, c, W, H);
    expect(z.s).toBe(2);
    const local = { x: p.x - c.x, y: p.y - c.y };
    expect(screen(z, local).x).toBeCloseTo(p.x);
    expect(screen(z, local).y).toBeCloseTo(p.y);
  });

  it('moves the pinched point with the fingers', () => {
    const from = { x: 520, y: 420 };
    const to = { x: 480, y: 380 };
    const z = pinchTo(IDENTITY, 3, from, to, c, W, H);
    const local = { x: from.x - c.x, y: from.y - c.y };
    expect(screen(z, local).x).toBeCloseTo(to.x);
    expect(screen(z, local).y).toBeCloseTo(to.y);
  });

  it('zooms again from an already zoomed state without drifting', () => {
    const p = { x: 650, y: 350 };
    const z1 = zoomAt(IDENTITY, 2, p, c, W, H);
    const z2 = zoomAt(z1, 4, p, c, W, H);
    const local = { x: (p.x - c.x - z1.x) / z1.s, y: (p.y - c.y - z1.y) / z1.s };
    expect(screen(z2, local).x).toBeCloseTo(p.x);
    expect(screen(z2, local).y).toBeCloseTo(p.y);
  });

  it('stays between whole-picture and the maximum', () => {
    expect(zoomAt(IDENTITY, 0.4, c, c, W, H)).toEqual(IDENTITY);
    expect(zoomAt(IDENTITY, 50, c, c, W, H).s).toBe(MAX_ZOOM);
  });

  it('never pans an edge past the frame', () => {
    expect(clampPan({ s: 1, x: 80, y: -40 }, W, H)).toEqual({ s: 1, x: 0, y: 0 });
    // at 2× the picture is 800×600: it can move 200 / 150 either way
    expect(clampPan({ s: 2, x: 999, y: -999 }, W, H)).toEqual({ s: 2, x: 200, y: -150 });
    // zooming at a corner can't expose the background either
    const z = zoomAt(IDENTITY, 2, { x: c.x + W / 2, y: c.y + H / 2 }, c, W, H);
    expect(Math.abs(z.x)).toBeLessThanOrEqual(W / 2);
    expect(Math.abs(z.y)).toBeLessThanOrEqual(H / 2);
  });

  it('knows when it is zoomed', () => {
    expect(isZoomed(IDENTITY)).toBe(false);
    expect(isZoomed({ s: 1.5, x: 0, y: 0 })).toBe(true);
  });
});
