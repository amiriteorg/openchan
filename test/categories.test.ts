import { it, expect } from 'vitest';
import { categorize, hasMediaIntent, isSpam, isTextScreenshot, topicFor, topicScore, topicById } from '../src/lib/categories';

// Golden examples for the topic classifier. Titles are real results the feed returned.
const ok = (cond: boolean, label: string, _extra = '') => it(label, () => expect(cond).toBe(true));
const has = (topic: string, text: string, host?: string) => topicScore(topicById(topic)!, text, host) >= 1;

// --- topic routing
for (const [q, t] of [['Web design', 'web design'], ['webdesign', 'web design'], ['#WebDesign', 'web design'], ['UI', 'ui'], ['Posters', 'posters'], ['Typography', 'typography'], ['3D', '3d'], ['Textures', 'textures'], ['streetwear', 'streetwear']] as const) {
  ok(topicFor(q)?.id === t, `topicFor(${JSON.stringify(q)}) = ${t}`, `got ${topicFor(q)?.id}`);
}
ok(topicFor('red bicycle') === undefined, 'free text is not a topic');

// --- web design: true positives
for (const s of [
  'Mobile and desktop one-page business landing page',
  'A screenshot of the retro rabbit hole website',
  'Adaptive vs responsive web design',
  'Web design in HTML5',
  'New portfolio site, built with plain CSS #webdesign',
  'Homepage redesign for a coffee roaster',
  'Three websites I made this month',
]) ok(has('web design', s), `web design ✓ ${s}`);

// --- web design: false friends seen in production
for (const s of [
  'Dish with Design of Maple Leaves and Spider Web',
  'Sword Guard (Tsuba) Depicting Spider Web on a Fence',
  'Woman with Spider\'s Web Between Bare Trees',
  'Spider and Web Table Lamp',
  'POST MEDIEVAL TOKEN',
  'General wallpaper',
  'KSC-03pd0754',
  'Skylab',
  'Another suit design i\'ve made for my web comic',
]) ok(!has('web design', s), `web design ✗ ${s}`);

// --- other topics
ok(has('typography', 'Type specimen of Akzidenz Grotesk'), 'typography ✓ specimen');
ok(has('typography', 'Hand lettering for a shop sign'), 'typography ✓ lettering');
ok(!has('typography', 'Blood type chart'), 'typography ✗ blood type');
ok(has('posters', 'Swiss gig poster, screen printed'), 'posters ✓ gig poster');
ok(!has('posters', 'Poster Child'), 'posters ✗ poster child');
ok(has('branding', 'Logo and visual identity for a bakery'), 'branding ✓ identity');
ok(has('fashion', 'Evening dress, silk, 1925'), 'fashion ✓ dress');
ok(has('architecture', 'Brutalist concrete housing block'), 'architecture ✓ brutalist');
ok(!has('architecture', 'Notes on software architecture'), 'architecture ✗ software');
ok(has('space', 'Carina Nebula captured by Webb'), 'space ✓ nebula');
ok(!has('space', 'My minimal desk workspace'), 'space ✗ workspace');
ok(has('3d', 'Blender render of a ceramic vase'), '3d ✓ blender');
ok(has('web design', 'anything at all', 'minimal.gallery'), 'gallery host ⇒ web design');
ok(has('typography', 'photo', 'fontsinuse.com'), 'fontsinuse ⇒ typography');
ok(categorize('Landing page hero section with a big serif headline')[0] === 'web design', 'categorize ranks web design first', JSON.stringify(categorize('Landing page hero section with a big serif headline')));

// --- media intent: music/books/TV sources only when asked for
ok(!hasMediaIntent('web design'), 'no media intent: web design');
ok(!hasMediaIntent('typography'), 'no media intent: typography');
ok(hasMediaIntent('album covers 1970s'), 'media intent: album covers');
ok(hasMediaIntent('sci-fi book covers'), 'media intent: book covers');
ok(hasMediaIntent('film stills'), 'media intent: film');

// --- spam and text screenshots
// service ads seen under #webdesign on Bluesky / Misskey
for (const s of [
  'Looking for a professional WordPress website designer in Guildford? We build modern, mobile-friendly sites',
  'Grow your business with a smart, effective website from Chelmsford Local Web Design',
  'What Actually Affects the Cost of a Business Website?',
  'They were incredibly professional and efficient, and they could speak my language.',
  'The Coming Soon Maintenance Mode Pro plugin for WordPress provides a professional solution',
  'First impressions happen in seconds. Don\u2019t let a slow or confusing site lose them.',
  'Professional WordPress Website & Blog Design & Development! Custom, responsive sites',
  'Simple Website Ideas for a Local Grocery Store. A local grocery store doesn\u2019t need a complicated website',
]) ok(isSpam(s), `service ad ✓ ${s.slice(0, 50)}`);
// …while real design posts stay
for (const s of [
  'New portfolio site, built with plain CSS #webdesign',
  'We made a variable font for our studio signage',
  'Landing page exploration for a ceramic studio, light and dark',
  'Redesigned my personal website this weekend',
]) ok(!isSpam(s), `not an ad ✓ ${s}`);
for (const s of ['AI Search Optimization by USA Marketing Pros', 'Google Ads for Arlington VA Businesses by USA', 'Grow your business — hire us for SEO', '50% off this weekend, link in bio'])
  ok(isSpam(s), `spam ✓ ${s}`);
for (const s of ['Brutalist concrete housing block', 'Swiss gig poster, screen printed', 'Hero section'])
  ok(!isSpam(s), `not spam ✓ ${s}`);
ok(isTextScreenshot('Screenshot of a tweet by @someone'), 'text screenshot ✓ tweet');
ok(!isTextScreenshot('A screenshot of the retro rabbit hole website'), 'website screenshot is fine');

