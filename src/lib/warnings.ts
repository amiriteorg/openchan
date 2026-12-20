import { matureTextScore } from './webCrawl';

/*
 * Content warnings, sorted the openchan way (README, "What it shows"):
 * - sexual material is 18+: hidden unless the switch is on;
 * - everything else a poster or a labeller warned about (violence, gore,
 *   death, war, politics, a phobia…) is shown to everyone, blurred, with the
 *   warning on top: one tap to see it. Reality isn't hidden, nobody is
 *   ambushed by it either.
 */

const SEXUAL =
  /\b(nsfw|nud(e|es|ity)|naked|sex(ual|y)?|lewd|porn\w*|explicit|18\+|r-?18|suggestive|lingerie|boobs?|tits|ecchi|hentai|kink\w*|fetish\w*|thirst\w*|horny|butt|bulge|nipples?|genitals?|onlyfans)\b/i;
const GRAPHIC =
  /\b(gore|gory|blood\w*|violen\w*|death|dead|corpses?|bod(y|ies)|injur\w*|wounds?|war|warfare|killing|killed|murder\w*|shooting|bomb\w*|tortur\w*|self[- ]?harm|suicide|abuse|graphic|disturbing|surgery|medical|needles?|animal death|executions?|massacre|genocide)\b/i;

export interface Warning {
  /** goes behind the 18+ switch */
  mature?: boolean;
  /** shown blurred under this label */
  warning?: string;
}

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};

/**
 * From a fediverse post: `sensitive` (or a sensitive file) and its content-warning text.
 * Sensitive with no reason given usually means nudity: 18+.
 */
export function fromContentWarning(sensitive: boolean, cw: string | null | undefined): Warning {
  const text = (cw ?? '').trim();
  if (!sensitive && !text) return {};
  if (!text) return { mature: true };
  if (SEXUAL.test(text) || matureTextScore(text) > 0) return { mature: true };
  return { warning: GRAPHIC.test(text) ? `Graphic: ${short(text)}` : short(text) };
}

/** From Bluesky moderation labels. */
export function fromLabels(labels: string[]): Warning {
  const sexual = labels.some((l) => l === 'porn' || l === 'sexual' || l === 'nudity' || l === 'sexual-figurative');
  if (sexual) return { mature: true };
  if (labels.some((l) => l === 'graphic-media' || l === 'gore' || l === 'nsfl' || l === 'corpse')) return { warning: 'Graphic' };
  if (labels.some((l) => l === 'self-harm')) return { warning: 'Self-harm' };
  if (labels.some((l) => l === '!warn')) return { warning: 'Content warning' };
  return {};
}
