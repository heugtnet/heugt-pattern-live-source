#!/usr/bin/env node
// コードを配信に採用できるか検査する: node src/check.js <file.js>
import fs from 'node:fs';
import { validate } from './validate.js';

const file = process.argv[2];
if (!file) {
  console.error('使い方: node src/check.js <file.js>');
  process.exit(1);
}
const r = await validate(fs.readFileSync(file, 'utf8'));
if (!r.ok) {
  console.error(`NG: ${r.error}`);
  process.exit(2);
}
console.log(`OK: 1 サイクル最大 ${r.maxHaps} 音, 音色 ${r.sounds.join(' ') || '(なし)'}${r.cps ? `, cps ${r.cps}` : ''}`);
for (const w of r.warnings) console.log(`  警告: ${w}`);
