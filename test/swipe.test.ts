import { describe, expect, it } from 'vitest';
import { swipeOf } from '../web/src/swipe';

describe('viewer swipes', () => {
  it('a long drag or a quick flick turns the page', () => {
    expect(swipeOf('x', -140, 5, 0, 390)).toBe('next');
    expect(swipeOf('x', 140, 5, 0, 390)).toBe('prev');
    expect(swipeOf('x', -40, 0, -0.8, 390)).toBe('next');
  });
  it('a small nudge, or dragging out and back again, changes nothing', () => {
    expect(swipeOf('x', -60, 0, 0, 390)).toBeNull();
    expect(swipeOf('x', -10, 0, -2, 390)).toBeNull();
    expect(swipeOf('x', -200, 0, 0.6, 390)).toBeNull();
    expect(swipeOf('y', 0, 150, -0.6, 390)).toBeNull();
  });
  it('down puts the picture back, up brings the details', () => {
    expect(swipeOf('y', 0, 130, 0, 390)).toBe('down');
    expect(swipeOf('y', 0, 40, 0.7, 390)).toBe('down');
    expect(swipeOf('y', 0, -60, 0, 390)).toBe('up');
    expect(swipeOf('y', 0, 40, 0.1, 390)).toBeNull();
  });
});
