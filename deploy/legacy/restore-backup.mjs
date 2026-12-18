#!/usr/bin/env node
// Restore data/index.json and data/public.json from an /api/backup.json export.
// Usage: node deploy/restore-backup.mjs /path/to/openchan-backup.json [age -d -i key]
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node deploy/restore-backup.mjs <openchan-backup.json>');
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const dir = path.join(process.cwd(), 'data');
fs.mkdirSync(dir, { recursive: true });
if (raw.index) {
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(raw.index));
  console.log(`restored data/index.json (${raw.index.items?.length ?? 0} items)`);
}
if (raw.public) {
  fs.writeFileSync(path.join(dir, 'public.json'), JSON.stringify(raw.public));
  console.log(`restored data/public.json (${raw.public.boards?.length ?? 0} boards, ${raw.public.posts?.length ?? 0} posts)`);
}
