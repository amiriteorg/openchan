// The National Gallery of Art's open data (CC0) → data/imports/nga.ndjson, which the crawl
// reads into the index (server/walks.ts). Paintings and prints first, by how much is known of them.
//   node scripts/import-nga.mjs [out]
import fs from 'node:fs';
import path from 'node:path';

const RAW = 'https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data';
const out = process.argv[2] || path.join('data', 'imports', 'nga.ndjson');

/** RFC 4180: quoted fields may hold commas, quotes and line breaks. */
function* rows(text) {
  let field = '', row = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') (field += '"'), i++;
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n') (row.push(field.replace(/\r$/, '')), (yield row), (row = []), (field = ''));
    else field += c;
  }
  if (field || row.length) (row.push(field), yield row);
}
async function table(name) {
  const r = await fetch(`${RAW}/${name}.csv`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const it = rows(await r.text());
  const head = it.next().value;
  return [...it].filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const [objects, images] = await Promise.all([table('objects'), table('published_images')]);
const byId = new Map(objects.map((o) => [o.objectid, o]));
const ORDER = ['Painting', 'Photograph', 'Sculpture', 'Decorative Art', 'Index of American Design', 'Drawing', 'Print'];
const list = images
  .filter((i) => i.openaccess === '1' && i.viewtype === 'primary' && byId.has(i.depictstmsobjectid) && Math.max(+i.width, +i.height) >= 900)
  .map((i) => ({ i, o: byId.get(i.depictstmsobjectid) }))
  .sort((a, b) => (ORDER.indexOf(a.o.classification) + 99) % 99 - ((ORDER.indexOf(b.o.classification) + 99) % 99) || a.o.objectid - b.o.objectid);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, list.map(({ i, o }) => JSON.stringify({
  u: i.uuid, o: o.objectid, t: o.title, a: o.attribution, d: o.displaydate, m: o.medium, c: o.classification.toLowerCase(),
  x: i.assistivetext.replace(/\s+/g, ' ').slice(0, 260) || undefined, w: +i.width, h: +i.height,
})).join('\n') + '\n');
console.log(`${list.length} works → ${out}`);
