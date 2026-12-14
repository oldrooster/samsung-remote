// Everything the app remembers, in one JSON file: the TVs (with their pairing tokens) and settings.
// Shared by every phone in the house. Which TV each phone last picked lives in that phone's browser.

import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
const FILE = path.join(DATA_DIR, 'remote.json');

let state = { tvs: [], settings: { subnet: process.env.SCAN_SUBNET || '' } };

export function load() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${FILE}:`, e.message);
  }
}

export function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE); // atomic: never a half-written file
}

export const data = () => state;
export const findTv = (id) => state.tvs.find((t) => t.id === id);
