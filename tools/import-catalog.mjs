// import-catalog.mjs — publish garments made in admin.html so every visitor can see them.
//
// admin.html saves garments only in ONE browser (IndexedDB). The admin button
// "Export all garments for publishing" downloads catalog-export.json; this script turns it into
//   assets/garments/<id>.png          (the cut-out garment image)
//   data/garments.json                (the garment data, image path instead of the image)
// Existing entries with the same id are replaced; other catalog entries are kept.
//
// Usage (from the project folder):
//   node tools/import-catalog.mjs ~/Downloads/catalog-export.json
// Python analogy: json.load() the export, base64-decode each image into a file, json.dump() the catalog.

import fs from 'fs';
import path from 'path';

const exportPath = process.argv[2];
if (!exportPath) {
  console.error('Usage: node tools/import-catalog.mjs <catalog-export.json>');
  process.exit(1);
}

const root = process.cwd();
const catalogPath = path.join(root, 'data', 'garments.json');
const imageDir = path.join(root, 'assets', 'garments');
fs.mkdirSync(imageDir, { recursive: true });

const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const list = catalog.garments || [];

let added = 0, replaced = 0;
for (const g of exported.garments || []) {
  if (!g.id || !/^[a-z0-9-]+$/i.test(g.id)) { console.warn('skip (bad id):', g.id); continue; }
  const m = /^data:image\/(png|webp|jpeg);base64,(.+)$/.exec(g.imageDataUrl || '');
  if (!m) { console.warn('skip (no image):', g.id); continue; }
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const file = `${g.id}.${ext}`;
  fs.writeFileSync(path.join(imageDir, file), Buffer.from(m[2], 'base64'));

  const { imageDataUrl, isCustom, updatedAt, ...meta } = g;
  const entry = { ...meta, image: `assets/garments/${file}` };
  const i = list.findIndex((x) => x.id === g.id);
  if (i >= 0) { list[i] = entry; replaced++; } else { list.push(entry); added++; }
}

catalog.garments = list;
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
console.log(`Done: ${added} added, ${replaced} replaced. Images in assets/garments/, data in data/garments.json.`);
