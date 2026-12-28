/**
 * Self-contained dictionary loader for Scrubble.
 * Loads src/game/words.txt once into an in-memory Set<string> for O(1) validation.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORDS_PATH = join(__dirname, "words.txt");

let cachedWords: Set<string> | null = null;

export function getDictionary(): Set<string> {
  if (!cachedWords) {
    const raw = readFileSync(WORDS_PATH, "utf8");
    const set = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      const w = line.trim().toUpperCase();
      if (w.length >= 2) set.add(w);
    }
    cachedWords = set;
  }
  return cachedWords;
}

export function isValidWord(word: string): boolean {
  const normalized = word.trim().toUpperCase();
  if (normalized.length < 2 || !/^[A-Z]+$/.test(normalized)) return false;
  return getDictionary().has(normalized);
}

export function dictionarySize(): number {
  return getDictionary().size;
}
