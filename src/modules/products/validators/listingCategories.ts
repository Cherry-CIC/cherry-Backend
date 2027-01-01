import { ListingSafetyError, assertOwnedProductImages } from '../../../shared/utils/listingSafety';
import type { Product } from '../model/Product';

// Only the stable IDs and write rules live here. The app owns display labels,
// icons and shortcuts (e.g. maternity and school shoes point to one listing).
export const confirmations = [
  'new-only',
  'non-electronic',
  'complete',
  'working-audio',
  'working-video',
  'bric-a-brac',
] as const;
type Confirmation = (typeof confirmations)[number];
type Rule = Confirmation | 'standard' | 'clothing';
const rules = new Map<string, Map<string, Rule>>();
const branches = new Set<string>();
const paths = new Set<string>();

// Match the trusted parent document, never a department supplied by the seller.
function allow(roots: string[], rule: Rule, groups: Record<string, string>) {
  for (const root of roots) {
    const leaves = rules.get(root) ?? new Map<string, Rule>();
    for (const [branch, types] of Object.entries(groups)) {
      branches.add(branch);
      for (const type of types.trim().split(/\s+/)) {
        const path = branch + '/' + type;
        leaves.set(path, rule);
        paths.add(path);
      }
    }
    rules.set(root, leaves);
  }
}

allow(['women'], 'clothing', {
  tops: 't-shirts vests long-sleeved polos shirts blouses crop camisoles tunics',
  knitwear: 'jumpers cardigans knitted-vests roll-necks tops ponchos',
  hoodies: 'pullover zip-up sweatshirts fleeces',
  coats: 'winter raincoats puffers gilets trench parkas denim leather bomber lightweight faux-fur',
  trousers: 'casual cargo joggers leggings tailored wide-leg jeggings culottes cropped',
  shorts: 'denim casual cargo tailored cycling',
  sportswear: 'tops bottoms shorts jackets football leggings skirts yoga',
  nightwear: 'pyjamas dressing-gowns onesies lounge-sets bottoms nightdresses tops',
  bundles: 'clothing textiles',
  jeans: 'slim straight baggy skinny bootcut wide-leg boyfriend mom flared cropped',
  suits: 'blazers waistcoats jackets trouser-suits skirt-suits',
  jumpsuits: 'jumpsuits dungarees playsuits',
  dresses: 'casual summer mini midi maxi evening shirt wrap jumper bodycon prom bridesmaid wedding',
  skirts: 'skorts mini midi maxi denim pleated pencil a-line',
  sets: 'matching two-piece knitted tracksuits',
  swimwear: 'cover-ups sarongs',
});
allow(['women'], 'standard', {
  footwear: 'trainers boots sandals sports slippers heels flats formal walking wellingtons flip-flops',
});
allow(['women'], 'new-only', {
  socks: 'everyday thermal trainer tights stockings hold-ups',
  swimwear: 'shorts rash-vests swimsuits bikinis bikini-tops bikini-bottoms tankinis',
  bundles: 'new-only',
  underwear: 'thermals briefs knickers thongs bras bralettes lingerie-sets shapewear slips nursing-bras',
  tops: 'bodysuits',
  sportswear: 'sports-bras',
});

allow(['men'], 'clothing', {
  tops: 't-shirts vests long-sleeved polos rugby henley',
  knitwear: 'jumpers cardigans knitted-vests roll-necks half-zip',
  hoodies: 'pullover zip-up sweatshirts fleeces',
  coats: 'winter raincoats puffers gilets trench parkas denim leather bomber lightweight overcoats',
  trousers: 'casual cargo joggers chinos formal corduroy linen',
  shorts: 'denim casual cargo tailored chino',
  sportswear: 'tops bottoms shorts jackets football tracksuits rugby cycling running',
  nightwear: 'pyjamas dressing-gowns onesies lounge-sets bottoms',
  bundles: 'clothing textiles',
  jeans: 'slim straight baggy skinny bootcut relaxed regular tapered',
  suits: 'blazers waistcoats jackets two-piece three-piece tuxedos trousers',
  shirts: 'casual formal short-sleeved overshirts denim flannel',
  workwear: 'trousers shirts overalls jackets aprons',
});
allow(['men'], 'standard', {
  footwear: 'trainers boots sandals sports slippers heels flats formal walking wellingtons flip-flops',
});
allow(['men'], 'new-only', {
  socks: 'everyday thermal trainer sports dress',
  swimwear: 'shorts rash-vests trunks briefs',
  bundles: 'new-only',
  underwear: 'thermals briefs boxers boxer-briefs trunks base-layers',
});

allow(['unisex'], 'clothing', {
  tops: 't-shirts vests long-sleeved polos shirts',
  knitwear: 'jumpers cardigans knitted-vests',
  hoodies: 'pullover zip-up sweatshirts',
  coats: 'winter raincoats puffers gilets jackets',
  trousers: 'casual cargo joggers leggings',
  shorts: 'denim casual cargo sports',
  sportswear: 'tops bottoms tracksuits team-shirts',
  nightwear: 'pyjamas dressing-gowns onesies lounge-sets',
  bundles: 'clothing textiles',
  jeans: 'slim straight baggy wide-leg relaxed',
  jumpsuits: 'jumpsuits dungarees overalls',
});
allow(['unisex'], 'standard', {
  footwear: 'trainers boots sandals sports slippers shoes',
});
allow(['unisex'], 'new-only', {
  socks: 'everyday thermal tights stockings',
  swimwear: 'shorts rash-vests swimsuits',
  bundles: 'new-only',
  underwear: 'thermals pants',
});

allow(['children'], 'clothing', {
  tops: 't-shirts vests long-sleeved polos shirts blouses',
  knitwear: 'jumpers cardigans',
  hoodies: 'pullover zip-up sweatshirts fleeces',
  coats: 'winter raincoats puffers gilets jackets snowsuits',
  trousers: 'casual cargo joggers leggings chinos',
  shorts: 'denim casual cargo sports',
  sportswear: 'tops bottoms tracksuits rugby football dancewear gymnastics',
  nightwear: 'pyjamas dressing-gowns onesies nightdresses',
  bundles: 'clothing textiles baby',
  jumpsuits: 'jumpsuits dungarees playsuits',
  dresses: 'casual summer occasion',
  skirts: 'skorts skirts',
  jeans: 'jeans',
  baby: 'bodysuits sleepsuits rompers baby-grows outfits cardigans trousers dresses jackets pramsuits hats booties',
  school: 'shirts blouses polos jumpers cardigans blazers trousers skirts pinafores dresses ties pe-kits',
  occasionwear: 'suits waistcoats party-dresses bridesmaid formal',
  'fancy-dress': 'costumes dressing-up themed',
});
allow(['children'], 'standard', {
  footwear: 'trainers boots sandals sports slippers school wellingtons pre-walkers first-walkers plimsolls',
});
allow(['children'], 'new-only', {
  socks: 'everyday tights',
  swimwear: 'shorts rash-vests swimsuits trunks sets',
  bundles: 'new-only',
  underwear: 'boxers pants briefs vests',
});

allow(['accessories'], 'standard', {
  bags: 'handbags shoulder crossbody totes clutches backpacks holdalls bum-bags gym laptop',
  wallets: 'purses wallets cardholders coin-purses',
  headwear: 'caps beanies bucket sun berets fascinators headbands headscarves',
  scarves: 'scarves shawls wraps snoods',
  belts: 'waist trouser fashion braces',
  gloves: 'gloves mittens fingerless',
  jewellery: 'necklaces bracelets rings brooches charms anklets cufflinks',
  hair: 'clips scrunchies hairbands bows',
  formal: 'ties bow-ties pocket-squares tie-clips',
  travel: 'luggage-tags passport-holders organisers wash-bags',
  bundles: 'accessories',
});

allow(['books'], 'standard', {
  fiction: `
    science-fiction fantasy crime-and-mystery thrillers-and-suspense romance historical
    contemporary literary horror adventure classics humour-and-satire dystopian western
    short-stories comics-and-graphic-novels manga poetry-and-plays general
  `,
  'non-fiction': `
    biography-and-memoir history true-crime science-and-nature environment
    technology-and-computing business-and-economics personal-finance politics-and-society law
    psychology philosophy religion-and-spirituality health-and-wellbeing self-help
    parenting-and-family food-and-drink travel-and-guides sport-and-outdoors
    art-design-and-photography music-film-and-performing-arts crafts-and-hobbies
    home-and-garden fashion-and-beauty education-and-textbooks languages reference
    essays-and-journalism humour general
  `,
  bundles: 'books',
});

allow(['board games', 'toys & games'], 'non-electronic', {
  toys: 'soft-toys figures dolls building-sets pretend-play',
  bundles: 'toys',
});
allow(['board games', 'toys & games'], 'complete', {
  tabletop: 'board-games card-games jigsaws puzzles',
  bundles: 'games-and-puzzles',
});

allow(['vinyl & disk', 'music'], 'working-audio', {
  music: 'vinyl cds cassettes',
  bundles: 'cds-and-vinyl',
});

allow(['film & games'], 'working-video', {
  'film-and-tv': 'dvds blu-rays box-sets',
  'video-games': 'console handheld pc',
  bundles: 'dvds-and-games',
});

allow(['bric-a-brac'], 'bric-a-brac', {
  'home-decor': 'ornaments picture-frames wall-art vases',
  stationery: 'notebooks postcards bookmarks greetings-cards',
  collectables: 'stamps souvenir-spoons decorative-plates',
  bundles: 'bric-a-brac',
});

export const isSubcategory = (id: unknown): id is string => typeof id === 'string' && paths.has(id);
export const isSubcategoryFilter = (id: string) => branches.has(id) || paths.has(id);

export const LISTING_QUALITIES = ['NEW', 'EXCELLENT', 'GOOD', 'FAIR', 'WORN', 'TEXTILES'];
// Keep the exact printed label (including international sizes and half sizes).
export const SIZE_LABEL = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,/+()'"’″&–-]{0,63}$/u;

type Listing = Pick<
  Product,
  'subcategoryId' | 'size' | 'quality' | 'number' | 'description' | 'userId' | 'product_images'
>;

function invalid(message: string): never {
  throw new ListingSafetyError(400, 'LISTING_VALIDATION_FAILED', message);
}

export function validateListingDepartment(categoryName: string): string {
  const parent = typeof categoryName === 'string' ? categoryName.trim().toLowerCase() : '';
  if (parent === 'electronics') invalid('Electronics cannot be listed.');
  return parent;
}

export function validateListingCategory(
  categoryName: string,
  item: Listing,
  confirmation?: string,
  requireConfirmation = true,
): void {
  const parent = validateListingDepartment(categoryName);
  const id = item.subcategoryId;
  if (id === undefined) {
    // Older apps send only an existing department. New departments have no
    // legacy listings and must never offer an unrestricted parent option.
    if (confirmation || ['bric-a-brac', 'film & games', 'toys & games', 'music'].includes(parent)) {
      invalid('Choose a specific item type.');
    }
    return;
  }

  const rule = rules.get(parent)?.get(id);
  if (!rule) invalid('Choose an item type within this category.');
  const expected = rule === 'standard' || rule === 'clothing' ? undefined : rule;
  if ((requireConfirmation || confirmation !== undefined) && confirmation !== expected) {
    invalid('Confirm the restrictions for the selected item type.');
  }

  const bundle = id.startsWith('bundles/');
  if (bundle && (item.number !== 1 || !item.description?.trim())) {
    invalid('Describe the bundle contents and sell the whole bundle as one listing.');
  }
  if (bundle && (id === 'bundles/textiles') !== (item.quality === 'TEXTILES')) {
    invalid('Use the Textiles condition and bundle type together.');
  }
  if (
    !LISTING_QUALITIES.includes(item.quality) ||
    (rule !== 'clothing' && ['WORN', 'TEXTILES'].includes(item.quality))
  ) {
    invalid('Choose a valid condition for this item type.');
  }
  if (typeof item.size !== 'string' || item.size.trim() !== item.size || !SIZE_LABEL.test(item.size)) {
    invalid('Enter a valid size label.');
  }
  if (item.size === 'No size label' && item.quality !== 'TEXTILES' && !item.description?.trim()) {
    invalid('Include the measurements in the description.');
  }
  if (rule === 'new-only') {
    if (item.quality !== 'NEW' || item.size === 'No size label' || !item.product_images?.length) {
      invalid('New items require the printed size and a photo of the tags or sealed packaging.');
    }
    assertOwnedProductImages(item.product_images, item.userId);
  }
}
