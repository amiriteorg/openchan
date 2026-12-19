import { describe, expect, it } from 'vitest';
import { fromContentWarning, fromLabels } from '../src/lib/warnings';

describe('content warnings: blurred, or 18+', () => {
  it('sexual warnings and bare "sensitive" go behind 18+', () => {
    expect(fromContentWarning(true, 'nsfw')).toEqual({ mature: true });
    expect(fromContentWarning(true, 'lewd art')).toEqual({ mature: true });
    expect(fromContentWarning(true, '')).toEqual({ mature: true });
  });
  it('violence, death and war are shown blurred with the warning', () => {
    expect(fromContentWarning(true, 'blood, war')).toEqual({ warning: 'Graphic: blood, war' });
    expect(fromContentWarning(true, 'dead animal')).toEqual({ warning: 'Graphic: dead animal' });
  });
  it('any other warning (politics, phobias) is shown blurred too, not hidden', () => {
    expect(fromContentWarning(true, 'uspol')).toEqual({ warning: 'uspol' });
    expect(fromContentWarning(false, 'spiders')).toEqual({ warning: 'spiders' });
  });
  it('no warning, nothing to do', () => {
    expect(fromContentWarning(false, null)).toEqual({});
  });
  it('Bluesky labels', () => {
    expect(fromLabels(['graphic-media'])).toEqual({ warning: 'Graphic' });
    expect(fromLabels(['gore', 'porn'])).toEqual({ mature: true });
    expect(fromLabels(['!no-unauthenticated'])).toEqual({});
  });
});
