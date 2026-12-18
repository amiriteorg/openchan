import { TOPICS } from '../src/lib/categories';

/**
 * Search vocabulary for the bulk crawler: creative topics first (what the feed
 * shows), then a broad visual vocabulary. Safe-for-work only: nothing here is
 * meant to surface adult material, and the crawler runs with mature=false.
 */

const DESIGN = [
  'poster', 'swiss poster', 'bauhaus', 'modernist poster', 'propaganda poster', 'travel poster', 'film poster', 'concert poster',
  'typography', 'type specimen', 'lettering', 'calligraphy', 'signage', 'wayfinding', 'logo', 'logotype', 'monogram', 'emblem',
  'trademark', 'brand identity', 'packaging', 'label design', 'book cover', 'book design', 'magazine cover', 'magazine layout',
  'editorial design', 'album cover', 'record sleeve', 'infographic', 'diagram', 'map', 'cartography', 'chart', 'pictogram', 'icon',
  'pattern', 'ornament', 'textile pattern', 'wallpaper design', 'tile pattern', 'mosaic', 'stained glass', 'marbled paper',
  'letterpress', 'woodcut', 'linocut', 'screen print', 'risograph', 'lithograph', 'etching', 'engraving', 'collage', 'photomontage',
  'user interface', 'dashboard', 'mobile app', 'website', 'landing page', 'grid layout', 'industrial design', 'product design',
  'furniture design', 'chair', 'lamp', 'ceramics', 'glassware', 'jewelry', 'watch', 'shoe design', 'automobile design', 'graphic design',
];

const ART = [
  'painting', 'oil painting', 'watercolor', 'gouache', 'ink drawing', 'charcoal drawing', 'pencil sketch', 'pastel', 'fresco', 'mural',
  'portrait', 'self-portrait', 'still life', 'landscape painting', 'seascape', 'cityscape', 'botanical illustration', 'scientific illustration',
  'anatomical drawing', 'natural history', 'ukiyo-e', 'japanese woodblock', 'chinese painting', 'persian miniature', 'illuminated manuscript',
  'icon painting', 'renaissance', 'baroque', 'rococo', 'neoclassicism', 'romanticism', 'impressionism', 'post-impressionism', 'pointillism',
  'expressionism', 'fauvism', 'cubism', 'futurism', 'constructivism', 'suprematism', 'de stijl', 'art nouveau', 'art deco', 'surrealism',
  'dada', 'abstract expressionism', 'color field', 'minimalism', 'op art', 'pop art', 'symbolism', 'pre-raphaelite', 'hudson river school',
  'sculpture', 'bronze sculpture', 'marble statue', 'relief', 'tapestry', 'embroidery', 'quilt', 'textile', 'carpet', 'kimono',
  'mask', 'figurine', 'vase', 'porcelain', 'lacquer', 'armor', 'sword', 'coin', 'medal', 'clock', 'musical instrument', 'manuscript',
];

const PHOTO = [
  'photography', 'street photography', 'documentary photography', 'black and white photography', 'film photography', 'analog photo',
  'portrait photography', 'fashion photography', 'architecture photography', 'landscape photography', 'night photography', 'long exposure',
  'aerial photography', 'drone photo', 'macro photography', 'still life photography', 'food photography', 'product photography',
  'astrophotography', 'underwater photography', 'wildlife photography', 'bird photography', 'infrared photography', 'daguerreotype',
  'tintype', 'cyanotype', 'polaroid', 'vintage photograph', 'glass plate negative', 'stereograph', 'lantern slide', 'postcard',
];

const PLACES = [
  'architecture', 'brutalism', 'brutalist architecture', 'modernist architecture', 'gothic cathedral', 'mosque', 'temple', 'pagoda',
  'castle', 'palace', 'ruins', 'bridge', 'lighthouse', 'skyscraper', 'staircase', 'spiral staircase', 'facade', 'courtyard', 'garden',
  'japanese garden', 'greenhouse', 'library interior', 'interior design', 'living room', 'kitchen', 'bedroom', 'museum interior',
  'theatre', 'cinema', 'train station', 'subway', 'airport', 'harbor', 'market', 'street', 'alley', 'rooftop', 'neon sign', 'storefront',
  'cafe', 'diner', 'gas station', 'motel', 'farmhouse', 'cabin', 'villa', 'mid-century modern house', 'concrete', 'tower', 'dome', 'arch',
  'paris', 'tokyo', 'new york', 'london', 'rome', 'venice', 'kyoto', 'istanbul', 'marrakech', 'havana', 'hong kong', 'berlin',
  'copenhagen', 'stockholm', 'amsterdam', 'barcelona', 'lisbon', 'mexico city', 'seoul', 'shanghai', 'iceland', 'norway', 'scotland',
  'patagonia', 'sahara', 'himalaya', 'alps', 'yosemite', 'grand canyon', 'amazon rainforest', 'antarctica', 'arctic',
];

const NATURE = [
  'mountain', 'forest', 'waterfall', 'river', 'lake', 'ocean', 'beach', 'coast', 'cliff', 'desert', 'dunes', 'canyon', 'glacier',
  'volcano', 'cave', 'island', 'meadow', 'field', 'valley', 'swamp', 'tundra', 'aurora', 'northern lights', 'sunset', 'sunrise',
  'clouds', 'storm', 'lightning', 'fog', 'rain', 'snow', 'ice', 'frost', 'rainbow', 'moon', 'stars', 'milky way', 'galaxy', 'nebula',
  'planet', 'eclipse', 'comet', 'earth from space', 'flower', 'rose', 'tulip', 'orchid', 'lotus', 'cherry blossom', 'sunflower',
  'tree', 'oak', 'pine', 'palm tree', 'leaves', 'autumn', 'moss', 'fern', 'mushroom', 'fungi', 'cactus', 'succulent', 'seaweed',
  'coral reef', 'shell', 'mineral', 'crystal', 'gemstone', 'fossil', 'rock formation', 'geology', 'microscope', 'cell', 'snowflake',
  'bird', 'owl', 'eagle', 'hummingbird', 'parrot', 'peacock', 'flamingo', 'swan', 'butterfly', 'moth', 'beetle', 'bee', 'dragonfly',
  'spider web', 'fish', 'jellyfish', 'octopus', 'whale', 'dolphin', 'shark', 'turtle', 'frog', 'snake', 'lizard', 'cat', 'dog',
  'horse', 'deer', 'fox', 'wolf', 'bear', 'lion', 'tiger', 'leopard', 'elephant', 'giraffe', 'zebra', 'monkey', 'rabbit', 'squirrel',
];

const THINGS = [
  'fashion', 'streetwear', 'haute couture', 'runway', 'vintage fashion', 'dress', 'gown', 'suit', 'kimono fabric', 'hat', 'sneakers',
  'denim', 'knitwear', 'costume', 'uniform', 'folk costume', 'fashion plate', 'fashion illustration', 'hairstyle', 'makeup',
  'car', 'classic car', 'motorcycle', 'bicycle', 'train', 'locomotive', 'tram', 'airplane', 'airship', 'rocket', 'spacecraft', 'ship',
  'sailing ship', 'boat', 'submarine', 'robot', 'machine', 'engine', 'typewriter', 'camera', 'radio', 'television', 'computer',
  'synthesizer', 'guitar', 'piano', 'violin', 'drum', 'vinyl record', 'cassette', 'book', 'library', 'globe', 'telescope', 'compass',
  'food', 'bread', 'fruit', 'vegetables', 'coffee', 'tea', 'cocktail', 'wine', 'cake', 'sushi', 'kitchenware', 'teapot', 'bottle',
  'toy', 'doll', 'puppet', 'game board', 'playing cards', 'chess', 'kite', 'lantern', 'candle', 'mirror', 'window', 'door', 'key',
  'texture', 'wood texture', 'stone texture', 'metal texture', 'paper texture', 'fabric texture', 'rust', 'peeling paint', 'marble',
  'brick wall', 'gradient', 'abstract', 'geometric', 'minimal', 'symmetry', 'reflection', 'shadow', 'silhouette', 'light', 'smoke',
  'fire', 'water drop', 'bokeh', 'neon', 'glitch', 'pixel art', 'isometric', 'low poly', '3d render', 'blender', 'voxel', 'concept art',
  'illustration', 'children book illustration', 'comic', 'manga', 'animation cel', 'storyboard', 'character design', 'fantasy art',
  'science fiction art', 'retro futurism', 'cyberpunk', 'vaporwave', 'solarpunk', 'cottagecore', 'dark academia', 'y2k', 'memphis design',
  'festival', 'carnival', 'parade', 'circus', 'dance', 'ballet', 'theatre poster', 'opera', 'concert', 'sport', 'skateboarding', 'surfing',
  'climbing', 'skiing', 'football', 'boxing', 'chess player', 'market stall', 'craft', 'pottery', 'weaving', 'blacksmith', 'carpentry',
];

const WORLD = [
  'japan', 'china', 'india', 'nepal', 'tibet', 'mongolia', 'vietnam', 'thailand', 'cambodia', 'indonesia', 'bali', 'philippines',
  'korea', 'taiwan', 'iran', 'turkey', 'egypt', 'morocco', 'tunisia', 'ethiopia', 'kenya', 'tanzania', 'ghana', 'nigeria', 'senegal',
  'south africa', 'madagascar', 'peru', 'bolivia', 'chile', 'argentina', 'brazil', 'colombia', 'cuba', 'mexico', 'guatemala',
  'canada', 'alaska', 'new zealand', 'australia', 'greece', 'italy', 'spain', 'portugal', 'france', 'germany', 'austria',
  'switzerland', 'netherlands', 'belgium', 'denmark', 'sweden', 'finland', 'poland', 'czech', 'hungary', 'romania', 'russia',
  'georgia', 'armenia', 'uzbekistan', 'jordan', 'petra', 'angkor wat', 'machu picchu', 'taj mahal', 'great wall', 'pyramids',
  'stonehenge', 'acropolis', 'colosseum', 'alhambra', 'versailles', 'santorini', 'dolomites', 'lofoten', 'faroe islands', 'greenland',
];

const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'black', 'white', 'gold', 'pastel'];
const COLOR_SUBJECTS = ['poster', 'interior', 'flower', 'abstract', 'architecture', 'texture', 'landscape', 'dress', 'car', 'bird', 'pattern', 'still life', 'door', 'facade', 'sky', 'sneakers', 'ceramics', 'packaging'];
const ERAS = ['1890s', '1900s', '1910s', '1920s', '1930s', '1940s', '1950s', '1960s', '1970s', '1980s', '1990s'];
const ERA_SUBJECTS = ['poster', 'advertisement', 'fashion', 'photograph', 'interior', 'car', 'architecture', 'magazine', 'packaging', 'illustration', 'furniture', 'typography', 'street', 'family photo', 'airplane', 'book cover'];

export function bulkVocabulary(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (q: string) => {
    const k = q.toLowerCase().trim();
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(q);
  };
  for (const t of TOPICS) {
    push(t.query ?? t.id);
    for (const term of t.terms.slice(0, 8)) push(term);
  }
  for (const list of [DESIGN, ART, PHOTO, PLACES, NATURE, THINGS, WORLD]) for (const q of list) push(q);
  for (const c of COLORS) for (const s of COLOR_SUBJECTS) push(`${c} ${s}`);
  for (const e of ERAS) for (const s of ERA_SUBJECTS) push(`${e} ${s}`);
  return out;
}
