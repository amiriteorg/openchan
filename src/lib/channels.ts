import type { ChannelCategory, ChannelDef } from '../types';

export const CHANNEL_CATEGORIES: {
  id: ChannelCategory;
  label: string;
  tint: string;
  blurb: string;
}[] = [
  {
    id: 'design',
    label: 'Design',
    tint: '#ff8a68',
    blurb: 'Graphic design, type, architecture and applied art.',
  },
  {
    id: 'dark',
    label: 'Dark',
    tint: '#a78bfa',
    blurb: 'Night, gothic, occult, decay and horror.',
  },
  {
    id: 'fun',
    label: 'Fun',
    tint: '#f472b6',
    blurb: 'Pop, kitsch, arcade, circus and loud colour.',
  },
  {
    id: 'crime',
    label: 'Crime',
    tint: '#fbbf24',
    blurb: 'Noir, pulp, detectives, heists and true crime.',
  },
  {
    id: 'raw',
    label: 'Raw & real',
    tint: '#5ee2a0',
    blurb: 'Street, documentary, protest and vernacular photography.',
  },
  {
    id: 'nature',
    label: 'Nature',
    tint: '#38bdf8',
    blurb: 'Botanical plates, deep sea, fungi, anatomy and deep space.',
  },
  {
    id: 'art',
    label: 'Art',
    tint: '#fb923c',
    blurb: 'Museum masterpieces, prints, sculpture and fine-art photography.',
  },
  {
    id: 'fashion',
    label: 'Fashion',
    tint: '#f472b6',
    blurb: 'Editorial, street style, textiles and costume history.',
  },
  {
    id: 'science',
    label: 'Science',
    tint: '#22d3ee',
    blurb: 'Space, microscopes, engineering diagrams and mineral specimens.',
  },
  {
    id: 'places',
    label: 'Places',
    tint: '#34d399',
    blurb: 'Architecture, landscapes, cities and travel archives.',
  },
  {
    id: 'taste',
    label: 'Taste',
    tint: '#f59e0b',
    blurb: 'Food, drink, still life, packaging and table culture.',
  },
  {
    id: 'sport',
    label: 'Sport',
    tint: '#60a5fa',
    blurb: 'Athletics, movement, vintage posters and action photography.',
  },
];

export const CHANNELS: ChannelDef[] = [
  // Design
  {
    id: 'concrete-glass',
    category: 'design',
    title: 'Concrete & glass',
    query: 'brutalist architecture',
    blurb: 'Slabs, stairwells and hard light for structural boards.',
  },
  {
    id: 'swiss-pulse',
    category: 'design',
    title: 'Swiss pulse',
    query: 'swiss poster',
    blurb: 'Grids, grotesks and red ink. Poster logic for layout systems.',
  },
  {
    id: 'bauhaus-geometry',
    category: 'design',
    title: 'Bauhaus geometry',
    query: 'bauhaus',
    blurb: 'Primary colour, hard edges and useful objects.',
  },
  {
    id: 'type-specimens',
    category: 'design',
    title: 'Type specimens',
    query: 'typography',
    blurb: 'Covers and letterforms — steal the mechanics, not the work.',
  },
  {
    id: 'floating-world',
    category: 'design',
    title: 'Floating world',
    query: 'ukiyo-e',
    blurb: 'Prussian blue waves, flat colour and elegant line.',
  },

  // Dark
  {
    id: 'after-hours',
    category: 'dark',
    title: 'After hours',
    query: 'night photography',
    blurb: 'Sodium light, wet streets and the city after midnight.',
  },
  {
    id: 'gothic',
    category: 'dark',
    title: 'Gothic',
    query: 'gothic architecture',
    blurb: 'Stone, shadow and verticality — cathedrals and ruins.',
  },
  {
    id: 'occult',
    category: 'dark',
    title: 'Occult',
    query: 'occult',
    blurb: 'Alchemical plates, tarot, sigils and ritual objects.',
  },
  {
    id: 'abandoned',
    category: 'dark',
    title: 'Abandoned',
    query: 'abandoned places',
    blurb: 'Peeling paint, dead malls and nature reclaiming the built world.',
  },
  {
    id: 'midnight-horror',
    category: 'dark',
    title: 'Midnight horror',
    query: 'horror film poster',
    blurb: 'Lurid one-sheets, screaming type and midnight-movie dread.',
  },

  // Fun
  {
    id: 'acid-graphics',
    category: 'fun',
    title: 'Acid graphics',
    query: 'psychedelic poster',
    blurb: 'Loud gradients, warped type and maxed-out saturation.',
  },
  {
    id: 'pop',
    category: 'fun',
    title: 'Pop!',
    query: 'pop art',
    blurb: 'Ben-day dots, comic panels and supermarket irony.',
  },
  {
    id: 'arcade',
    category: 'fun',
    title: 'Arcade',
    query: 'arcade',
    blurb: 'CRT glow, pixel cabinets and neon high scores.',
  },
  {
    id: 'big-top',
    category: 'fun',
    title: 'Big top',
    query: 'circus poster',
    blurb: 'Sideshow banners, acrobats and hand-painted spectacle.',
  },
  {
    id: 'kitsch',
    category: 'fun',
    title: 'Kitsch',
    query: 'kitsch',
    blurb: 'Tchotchkes, velvet paintings and gloriously bad taste.',
  },

  // Crime
  {
    id: 'film-noir',
    category: 'crime',
    title: 'Film noir',
    query: 'film noir poster',
    blurb: 'Hard shadows and high contrast for dramatic references.',
  },
  {
    id: 'true-crime',
    category: 'crime',
    title: 'True crime',
    query: 'true crime',
    blurb: 'Case files, pulp paperbacks and podcast cover art.',
  },
  {
    id: 'heist',
    category: 'crime',
    title: 'Heist',
    query: 'heist',
    blurb: 'Getaway cars, crew posters and the perfect score.',
  },
  {
    id: 'detective',
    category: 'crime',
    title: 'Detective',
    query: 'detective',
    blurb: 'Magnifying glasses, trench coats and rain-slick streets.',
  },
  {
    id: 'wanted',
    category: 'crime',
    title: 'Wanted',
    query: 'wanted poster',
    blurb: 'Dead or alive — frontier notices and historical mugshots.',
  },

  // Raw & real
  {
    id: 'street',
    category: 'raw',
    title: 'Street',
    query: 'street photography',
    blurb: 'Decisive moments, candid glances and city crowds.',
  },
  {
    id: 'raw-real',
    category: 'raw',
    title: 'Raw & real',
    query: 'documentary photography',
    blurb: 'Unstaged, unretouched and straight from the contact sheet.',
  },
  {
    id: 'protest',
    category: 'raw',
    title: 'Protest',
    query: 'protest',
    blurb: 'Cardboard signs, marches and slogans in the street.',
  },
  {
    id: 'roadside',
    category: 'raw',
    title: 'Roadside',
    query: 'roadside america',
    blurb: 'Motels, gas stations, neon signs and open highway.',
  },
  {
    id: 'vernacular',
    category: 'raw',
    title: 'Vernacular',
    query: 'vernacular photography',
    blurb: 'Found snapshots, family albums and anonymous lives.',
  },

  // Nature
  {
    id: 'botanical-plates',
    category: 'nature',
    title: 'Botanical plates',
    query: 'botanical illustration',
    blurb: 'Herbarium sheets and scientific line work in deep greens.',
  },
  {
    id: 'deep-field',
    category: 'nature',
    title: 'Deep field',
    query: 'nebula',
    blurb: 'Dust clouds, star maps and mission photography.',
  },
  {
    id: 'deep-sea',
    category: 'nature',
    title: 'Deep sea',
    query: 'deep sea',
    blurb: 'Bioluminescence, strange fish and archive expeditions.',
  },
  {
    id: 'fungi',
    category: 'nature',
    title: 'Fungi',
    query: 'mushroom',
    blurb: 'Caps, gills and spore prints in field-guide colour.',
  },
  {
    id: 'anatomy',
    category: 'nature',
    title: 'Anatomy',
    query: 'anatomy illustration',
    blurb: 'Old medical plates, skeletons, muscles and organs.',
  },

  // Art
  {
    id: 'old-masters',
    category: 'art',
    title: 'Old masters',
    query: 'renaissance painting',
    blurb: 'Drapery, chiaroscuro and museum-grade oil painting.',
  },
  {
    id: 'impressionist-light',
    category: 'art',
    title: 'Impressionist light',
    query: 'impressionist painting',
    blurb: 'Loose brushwork, gardens and shimmering water.',
  },
  {
    id: 'marble-bronze',
    category: 'art',
    title: 'Marble & bronze',
    query: 'marble sculpture',
    blurb: 'Sculpture, plaster casts and classical figuration.',
  },
  {
    id: 'fine-art-photo',
    category: 'art',
    title: 'Fine art photo',
    query: 'fine art photography',
    blurb: 'Conceptual and gallery photography across eras.',
  },

  // Fashion
  {
    id: 'fashion-editorial',
    category: 'fashion',
    title: 'Editorial',
    query: 'fashion editorial',
    blurb: 'Studio lighting, couture and magazine spreads.',
  },
  {
    id: 'street-style',
    category: 'fashion',
    title: 'Street style',
    query: 'street style photography',
    blurb: 'Real people, real outfits, city pavements.',
  },
  {
    id: 'vintage-textile',
    category: 'fashion',
    title: 'Textile archive',
    query: 'vintage textile pattern',
    blurb: 'Prints, weaves, embroidery and pattern books.',
  },
  {
    id: 'historical-costume',
    category: 'fashion',
    title: 'Costume history',
    query: 'historical costume',
    blurb: 'Armour, gowns, uniforms and theatrical dress.',
  },

  // Science
  {
    id: 'deep-space',
    category: 'science',
    title: 'Deep space',
    query: 'nebula',
    blurb: 'Telescope imagery, galaxies and star fields.',
  },
  {
    id: 'microscope',
    category: 'science',
    title: 'Microscope',
    query: 'microscope photography',
    blurb: 'Cells, crystals and hidden worlds under the lens.',
  },
  {
    id: 'engineering-diagram',
    category: 'science',
    title: 'Engineering diagrams',
    query: 'vintage engineering diagram',
    blurb: 'Blueprints, exploded views and technical drawing.',
  },
  {
    id: 'mineral-specimen',
    category: 'science',
    title: 'Minerals',
    query: 'mineral specimen',
    blurb: 'Crystals, geodes and geological survey plates.',
  },

  // Places
  {
    id: 'coastlines',
    category: 'places',
    title: 'Coastlines',
    query: 'coastal landscape',
    blurb: 'Cliffs, surf, lighthouses and edge-of-land light.',
  },
  {
    id: 'tokyo-night',
    category: 'places',
    title: 'Tokyo night',
    query: 'tokyo street night',
    blurb: 'Neon alleys, rain reflections and dense city texture.',
  },
  {
    id: 'desert-dunes',
    category: 'places',
    title: 'Desert & dunes',
    query: 'desert dunes',
    blurb: 'Sand ridges, caravan routes and hard midday sun.',
  },
  {
    id: 'ancient-ruins',
    category: 'places',
    title: 'Ancient ruins',
    query: 'ancient ruins',
    blurb: 'Temples, amphitheatres and archaeological sites.',
  },

  // Taste
  {
    id: 'still-life',
    category: 'taste',
    title: 'Still life',
    query: 'still life painting',
    blurb: 'Fruit, flowers, copper pots and Dutch table scenes.',
  },
  {
    id: 'packaging-design',
    category: 'taste',
    title: 'Packaging',
    query: 'vintage packaging design',
    blurb: 'Labels, tins, matchboxes and old shop graphics.',
  },
  {
    id: 'artisan-bread',
    category: 'taste',
    title: 'Bread & pastry',
    query: 'artisan bread',
    blurb: 'Crusts, crumb, ovens and craft bakery textures.',
  },
  {
    id: 'cocktail-photo',
    category: 'taste',
    title: 'Cocktails',
    query: 'cocktail photography',
    blurb: 'Glassware, garnishes and bar lighting.',
  },

  // Sport
  {
    id: 'athletics-motion',
    category: 'sport',
    title: 'Motion',
    query: 'athletics motion photography',
    blurb: 'Runners, jumpers and bodies mid-flight.',
  },
  {
    id: 'vintage-sport-poster',
    category: 'sport',
    title: 'Vintage sports posters',
    query: 'vintage sports poster',
    blurb: 'Olympic graphics, cycling races and boxing bills.',
  },
  {
    id: 'skateboarding',
    category: 'sport',
    title: 'Skateboarding',
    query: 'skateboarding photography',
    blurb: 'Concrete, air time and street culture.',
  },
  {
    id: 'football-match',
    category: 'sport',
    title: 'Football',
    query: 'football match photography',
    blurb: 'Stadium crowds, mud, tifos and match action.',
  },
];

export function categoryMeta(id: ChannelCategory) {
  return CHANNEL_CATEGORIES.find((c) => c.id === id) ?? CHANNEL_CATEGORIES[0];
}

/** Channels grouped by category, preserving order. */
export function channelsByCategory(): Record<ChannelCategory, ChannelDef[]> {
  const out = {} as Record<ChannelCategory, ChannelDef[]>;
  for (const c of CHANNEL_CATEGORIES) out[c.id] = [];
  for (const ch of CHANNELS) out[ch.category].push(ch);
  return out;
}
