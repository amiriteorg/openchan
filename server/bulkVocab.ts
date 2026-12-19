import { TOPICS } from '../src/lib/categories';

/**
 * Search vocabulary for the bulk crawler: creative topics first (what the feed
 * shows), then a broad visual vocabulary, then the documentary record. The
 * crawler itself runs with mature=false (it stores what it finds unattended);
 * explicit material comes live from the sources when 18+ is on.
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

/**
 * Trade vocabulary, appended after everything above (crawl cursors index into
 * this list, so new terms only ever go at the end).
 */
const TRADES = [
  // fashion
  'trench coat', 'blazer', 'tailoring', 'pleated skirt', 'corset', 'bodice', 'crinoline', 'bustle dress', 'evening dress', 'ball gown',
  'wedding dress', 'shirt collar', 'lapel', 'ruffle', 'lace', 'brocade', 'velvet', 'silk', 'linen', 'tweed', 'tartan', 'plaid',
  'houndstooth', 'paisley', 'ikat', 'batik', 'block print textile', 'toile de jouy', 'chintz', 'damask', 'jacquard', 'tulle', 'sequins',
  'beadwork', 'smocking', 'quilted jacket', 'workwear', 'military jacket', 'bomber jacket', 'leather jacket', 'raincoat', 'cape',
  'shawl', 'scarf', 'gloves', 'fan', 'parasol', 'handbag', 'purse', 'belt buckle', 'button', 'brooch', 'necklace', 'earrings', 'ring',
  'bracelet', 'tiara', 'boots', 'heels', 'sandals', 'loafers', 'clogs', 'slippers', 'sewing pattern', 'dress pattern', 'mannequin',
  'textile sample', 'swatch book', 'fashion sketch', 'lookbook', 'menswear', 'womenswear', 'childrenswear', 'sportswear',
  // web, UI, product
  'web interface', 'app screen', 'ui kit', 'wireframe', 'mockup', 'design system', 'style guide', 'brand guidelines', 'button design',
  'navigation menu', 'data visualization', 'chart design', 'timetable', 'ticket design', 'menu design', 'business card', 'letterhead',
  'stationery', 'envelope', 'stamp', 'postage stamp', 'label', 'matchbox label', 'cigar band', 'tin can', 'bottle label', 'poster design',
  'flyer', 'leaflet', 'brochure', 'catalogue cover', 'trade catalogue', 'advertising poster', 'billboard', 'shop sign', 'enamel sign',
  'typeface', 'alphabet', 'initial letter', 'drop cap', 'blackletter', 'script lettering', 'stencil lettering', 'neon lettering',
  'product photography studio', 'radio design', 'telephone', 'kettle', 'toaster', 'clock design', 'tableware', 'cutlery', 'textile design',
  // interiors, architecture, landscape
  'interior', 'parlour', 'drawing room', 'dining room', 'bathroom', 'tiles', 'terrazzo', 'parquet', 'wallpaper', 'curtains', 'upholstery',
  'sofa', 'armchair', 'cabinet', 'bookcase', 'desk', 'mirror frame', 'chandelier', 'fireplace', 'staircase design', 'shopfront',
  'hotel lobby', 'restaurant interior', 'office interior', 'exhibition design', 'stage design', 'set design', 'pavilion', 'atrium',
  'floor plan', 'elevation drawing', 'architectural model', 'architectural drawing', 'blueprint', 'section drawing', 'perspective drawing',
  'landscape architecture', 'park design', 'fountain', 'gate', 'railing', 'ironwork', 'balcony', 'window design', 'column', 'capital',
  // craft & making
  'woodwork', 'marquetry', 'inlay', 'glassblowing', 'enamel', 'cloisonne', 'goldsmith', 'silverware', 'pewter', 'leatherwork',
  'bookbinding', 'paper cut', 'origami', 'basketry', 'lacework', 'needlework', 'sampler embroidery', 'rug', 'kilim', 'ceramic glaze',
  'stoneware', 'earthenware', 'tile design', 'azulejo', 'majolica', 'delftware', 'celadon', 'raku', 'studio pottery', 'model making',
];

/** Second trade list (2026-12): movements, makers, materials and techniques designers search by. Append only. */
const MAKERS = [
  // graphic design & type
  'swiss style', 'international typographic style', 'modernist graphic design', 'constructivist poster', 'polish poster', 'japanese poster',
  'cuban poster', 'psychedelic poster', 'punk flyer', 'zine', 'fanzine', 'gig poster', 'exhibition poster', 'olympic pictograms',
  'corporate identity', 'logo mark', 'wordmark', 'type foundry', 'specimen book', 'wood type', 'metal type', 'grotesque typeface',
  'serif typeface', 'art deco lettering', 'victorian typography', 'sign painting', 'ghost sign', 'hand lettering', 'mural lettering',
  'cassandre', 'mucha', 'toulouse-lautrec', 'jules cheret', 'aubrey beardsley', 'william morris', 'el lissitzky', 'rodchenko',
  'herbert bayer', 'jan tschichold', 'lucian bernhard', 'ludwig hohlwein', 'edward mcknight kauffer', 'abram games', 'paul rand',
  'saul bass', 'otl aicher', 'josef muller-brockmann', 'wim crouwel', 'massimo vignelli', 'alvin lustig', 'push pin studios',
  // architecture & interiors
  'bauhaus building', 'beaux-arts', 'gothic revival', 'victorian house', 'georgian architecture', 'tudor house', 'art deco building',
  'streamline moderne', 'international style', 'metabolism architecture', 'postmodern architecture', 'deconstructivism', 'parametric architecture',
  'vernacular architecture', 'adobe', 'timber frame', 'rammed earth', 'glass house', 'a-frame house', 'modernist villa', 'social housing',
  'housing estate', 'cooperative housing', 'concrete church', 'modernist church', 'stairwell', 'skylight', 'clerestory', 'cantilever',
  'colonnade', 'arcade', 'cloister', 'vaulted ceiling', 'coffered ceiling', 'mosaic floor', 'zellige', 'japanese interior', 'tatami',
  'scandinavian interior', 'mid-century interior', 'kitchen design', 'bathroom tiles', 'reading room', 'concert hall', 'swimming pool',
  'frank lloyd wright', 'le corbusier', 'mies van der rohe', 'alvar aalto', 'gaudi', 'louis kahn', 'oscar niemeyer', 'luis barragan',
  'carlo scarpa', 'eileen gray', 'charles rennie mackintosh', 'otto wagner', 'victor horta', 'adolf loos', 'eero saarinen',
  // furniture & objects
  'bentwood chair', 'windsor chair', 'thonet', 'eames chair', 'wishbone chair', 'cantilever chair', 'stool', 'daybed', 'chaise longue',
  'sideboard', 'credenza', 'chest of drawers', 'wardrobe', 'secretary desk', 'folding screen', 'pendant lamp', 'desk lamp', 'floor lamp',
  'table lamp', 'sconce', 'vase design', 'bowl', 'jug', 'pitcher', 'goblet', 'decanter', 'carafe', 'ashtray', 'radio cabinet', 'gramophone',
  'record player', 'sewing machine', 'calculator', 'wristwatch', 'pocket watch', 'fountain pen', 'pocket knife', 'tool design', 'scissors',
  // fashion & textile
  'haute couture gown', 'couture house', 'worth gown', 'poiret', 'fortuny', 'schiaparelli', 'chanel suit', 'dior new look', 'balenciaga',
  'flapper dress', 'tea gown', 'kimono pattern', 'hanbok', 'sari', 'kaftan', 'djellaba', 'poncho', 'embroidered jacket', 'kantha', 'suzani',
  'shibori', 'indigo dye', 'tie dye', 'resist dye', 'printed cotton', 'calico', 'wax print', 'kente cloth', 'mudcloth', 'tapa cloth',
  'woven textile', 'tapestry weaving', 'bauhaus textile', 'marimekko', 'liberty print', 'william morris pattern', 'arts and crafts',
  'costume design', 'theatre costume', 'millinery', 'hat design', 'shoe', 'boot design', 'glove', 'fan design', 'fashion magazine',
  'vogue cover', 'harper bazaar', 'pattern book', 'knitting pattern',
  // photography & image-making
  'platinum print', 'albumen print', 'gelatin silver print', 'salt print', 'photogram', 'autochrome', 'kodachrome', 'chromolithograph',
  'mezzotint', 'aquatint', 'drypoint', 'wood engraving', 'silkscreen', 'stencil', 'pochoir', 'gold leaf', 'ink wash', 'sumi-e',
  'botanical print', 'herbarium', 'natural history plate', 'ornithology plate', 'shell illustration', 'mineral specimen', 'scientific diagram',
  'anatomy plate', 'astronomical chart', 'star map', 'celestial atlas', 'nautical chart', 'city map', 'bird eye view map', 'panorama map',
  // nature & material reference
  'lichen', 'bark texture', 'sand texture', 'water texture', 'ice texture', 'cloud texture', 'concrete texture', 'plaster texture',
  'terracotta', 'patina', 'verdigris', 'copper', 'brass', 'gold', 'silver', 'chrome', 'aluminium', 'steel', 'glass texture', 'resin',
  'leather texture', 'felt', 'wool', 'cork', 'bamboo', 'rattan', 'wicker', 'stone wall', 'cobblestone', 'slate', 'granite', 'travertine',
];

/**
 * The world as it is: protest, war, labour, poverty, disaster, satire,
 * subcultures. openchan doesn't sweep reality under the rug (README, "What it
 * shows"); museums and archives hold a great deal of it. Appended last, so the
 * lanes that finished the earlier lists simply carry on here.
 */
const RECORD = [
  'protest', 'demonstration', 'protest sign', 'riot', 'strike', 'picket line', 'labor union', 'civil rights march', 'suffrage',
  'anti-war protest', 'occupation', 'barricade', 'police', 'prison', 'refugees', 'refugee camp', 'migration', 'border wall', 'checkpoint',
  'war photography', 'photojournalism', 'press photo', 'news photo', 'trench', 'bomb damage', 'air raid', 'ruins', 'war memorial',
  'soldiers', 'wartime poster', 'political cartoon', 'satire', 'caricature', 'election poster', 'campaign poster', 'propaganda leaflet',
  'pamphlet', 'manifesto', 'banner', 'flag', 'revolution', 'coup', 'parliament', 'courtroom', 'execution', 'famine', 'poverty',
  'slum', 'tenement', 'homelessness', 'child labor', 'factory workers', 'coal mine', 'steelworks', 'shipyard', 'sweatshop', 'dock workers',
  'disaster', 'flood', 'earthquake', 'wildfire', 'hurricane damage', 'industrial accident', 'pollution', 'oil spill', 'nuclear test',
  'hospital', 'operating theatre', 'asylum', 'epidemic', 'plague', 'quarantine', 'funeral', 'cemetery', 'memento mori', 'death mask',
  'graffiti', 'street art', 'zine', 'punk flyer', 'gig flyer', 'rave flyer', 'club flyer', 'squat', 'subculture', 'tattoo', 'tattoo flash',
  'skinheads', 'mods and rockers', 'hip hop', 'breakdance', 'skateboarding', 'raves', 'nightclub', 'drag', 'ballroom', 'pride march',
  'abandoned building', 'urban exploration', 'industrial ruins', 'ghost town', 'favela', 'night market', 'street market', 'bus station',
  'everyday life', 'working class', 'kitchen table', 'family photo', 'snapshot', 'found photo', 'mugshot', 'id photo', 'passport photo',
  // press archives (most mirrored on Wikimedia Commons and Europeana)
  'press photograph', 'news photograph', 'bain news service', 'harris & ewing', 'world telegram', 'new york world-telegram',
  'farm security administration', 'office of war information', 'bundesarchiv bild', 'anefo', 'nationaal archief', 'reportage',
  'street scene', 'demonstrators', 'strikers', 'eviction', 'bread line', 'soup kitchen', 'air raid shelter', 'evacuees', 'internment',
  'civil rights', 'anti-apartheid', 'berlin wall', 'student protest', 'coal strike', 'general strike', 'labour day', 'may day parade',
];

/** More of what designers collect, and the ephemera around it. */
const EPHEMERA = [
  'swiss style', 'isotype', 'sign painting', 'ghost sign', 'neon sign', 'hand-painted sign', 'shop sign', 'storefront', 'matchbook',
  'ticket stub', 'postage stamp', 'banknote', 'currency design', 'stamp design', 'sticker', 'band t-shirt', 'menu design', 'wine label',
  'beer label', 'cigarette pack', 'tin toy', 'vintage packaging', 'cereal box', 'record label', 'cassette', 'vhs cover', 'video game box',
  'pinball', 'arcade', 'comic book cover', 'pulp magazine', 'paperback cover', 'trading card', 'playing cards', 'board game', 'catalogue',
  'mail order catalog', 'advertisement', 'billboard', 'transit map', 'bus stop', 'street furniture', 'manhole cover', 'typewriter',
  'font specimen', 'wood type', 'blackletter', 'brush lettering', 'kinetic typography', 'motion graphics', 'web brutalism', 'pixel art',
  'demoscene', 'ascii art', 'early web', 'computer graphics', 'glitch art', 'generative art', 'plotter drawing', 'data visualization',
];

/**
 * Reality, unflinching: crime, war, the body, medicine, death and the margins,
 * and people at work, at rest and in motion. Safe-for-work crawl (nothing
 * sexual); graphic material is kept, not hidden (README, "What it shows").
 */
const REALITY = [
  // crime and its record
  'crime scene', 'crime scene photograph', 'police photograph', 'forensic photograph', 'weegee', 'murder scene', 'bank robbery', 'gangster',
  'prohibition raid', 'arrest', 'police raid', 'courtroom sketch', 'electric chair', 'gallows', 'prison cell', 'chain gang', 'wanted poster',
  // war
  'war footage', 'battlefield', 'combat photograph', 'trench warfare', 'bombed city', 'war dead', 'field hospital', 'prisoners of war',
  'liberation of the camps', 'hiroshima', 'nagasaki', 'vietnam war', 'korean war', 'world war i', 'world war ii', 'civil war photograph',
  'tank', 'artillery', 'military funeral', 'war crimes', 'ruined city', 'bomb shelter', 'gas mask', 'war refugees', 'child soldiers',
  // the body
  'anatomy', 'anatomical atlas', 'dissection', 'skeleton', 'skull', 'vesalius', 'gray\'s anatomy', 'wax anatomical model', 'ecorche',
  'anatomical theatre', 'muscles', 'nervous system', 'human heart', 'human brain', 'embryology',
  // medicine
  'medical photograph', 'surgery', 'operating room', 'x-ray', 'radiograph', 'pathology specimen', 'wound', 'amputation', 'prosthetic limb',
  'leprosy', 'smallpox', 'tuberculosis', 'polio', 'iron lung', 'field surgery', 'nurse', 'midwife', 'autopsy', 'morgue', 'medical museum',
  'teratology', 'dermatology', 'burn victim', 'plague doctor', 'vaccination', 'quarantine station',
  // death and the margins
  'post-mortem photography', 'death', 'cemetery', 'charnel house', 'ossuary', 'drug use', 'opium den', 'addiction', 'red light district',
  'freak show', 'circus sideshow', 'body modification', 'scarification', 'tattooed people', 'outsider art', 'asylum patients',
  // people
  'portrait of a man', 'portrait of a woman', 'elderly', 'faces', 'crowd', 'street vendors', 'fishermen', 'farmers', 'miners', 'factory girls',
  'families', 'wedding', 'festival', 'carnival', 'pilgrimage', 'nightlife', 'commuters', 'beggars',
  // action
  'boxing', 'wrestling', 'running', 'dance', 'ballet', 'sport photography', 'street fight', 'embrace', 'kiss', 'riot police', 'firefighters',
  'rescue', 'construction workers', 'welding', 'blacksmith', 'acrobats',
  // buildings
  'skyscraper construction', 'demolition', 'abandoned factory', 'housing estate', 'prison building', 'hospital building', 'power station',
  'bunker', 'gas station', 'motel', 'parking garage', 'shopping mall', 'subway station', 'interior of a church',
];

/**
 * The 18+ crawl's own terms first (adult art, photography and illustration),
 * then the whole main vocabulary asked with the 18+ flag: the crawl keeps only
 * what the sources mark adult.
 */
const ADULT = [
  'nude', 'nude art', 'nude photography', 'figure study', 'life drawing', 'erotic art', 'erotica', 'boudoir', 'pin-up', 'burlesque',
  'lingerie', 'fetish', 'bdsm', 'latex', 'shibari', 'rope bondage', 'leather', 'nsfw', 'nsfw art', 'ecchi', 'hentai', 'explicit',
  'sensual', 'body positive', 'nudism', 'naturism', 'artistic nude', 'classical nude', 'nude sculpture', 'vintage erotica', 'pulp',
  'stripper', 'cabaret', 'drag', 'queer art', 'gay art', 'lesbian art', 'kink', 'pornographic', 'adult comics',
];

export function adultVocabulary(): string[] {
  const seen = new Set<string>();
  return [...ADULT, ...bulkVocabulary()].filter((q) => !seen.has(q.toLowerCase()) && (seen.add(q.toLowerCase()), true));
}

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
  for (const q of TRADES) push(q);
  for (const q of MAKERS) push(q);
  for (const q of [...RECORD, ...EPHEMERA, ...REALITY]) push(q);
  return out;
}
