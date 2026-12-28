/**
 * Classic 15×15 Scrabble board layout, premium squares, and 100-tile English bag.
 */

import type { PlacedTile, Tile } from "../types.ts";

export const BOARD_SIZE = 15;
export const RACK_SIZE = 7;
export const CENTER_ROW = 7;
export const CENTER_COL = 7;
export const BINGO_BONUS = 50;

export type PremiumSquare = "TW" | "DW" | "TL" | "DL" | null;

const TW_COORDS = new Set([
  "0,0", "0,7", "0,14",
  "7,0", "7,14",
  "14,0", "14,7", "14,14",
]);

const DW_COORDS = new Set([
  "1,1", "2,2", "3,3", "4,4",
  "1,13", "2,12", "3,11", "4,10",
  "13,1", "12,2", "11,3", "10,4",
  "13,13", "12,12", "11,11", "10,10",
  "7,7",
]);

const TL_COORDS = new Set([
  "1,5", "1,9",
  "5,1", "5,5", "5,9", "5,13",
  "9,1", "9,5", "9,9", "9,13",
  "13,5", "13,9",
]);

const DL_COORDS = new Set([
  "0,3", "0,11",
  "2,6", "2,8",
  "3,0", "3,7", "3,14",
  "6,2", "6,6", "6,8", "6,12",
  "7,3", "7,11",
  "8,2", "8,6", "8,8", "8,12",
  "11,0", "11,7", "11,14",
  "12,6", "12,8",
  "14,3", "14,11",
]);

export function getPremiumSquare(row: number, col: number): PremiumSquare {
  const key = `${row},${col}`;
  if (TW_COORDS.has(key)) return "TW";
  if (DW_COORDS.has(key)) return "DW";
  if (TL_COORDS.has(key)) return "TL";
  if (DL_COORDS.has(key)) return "DL";
  return null;
}

export function getBoardPremiumLayout(): PremiumSquare[][] {
  return Array.from({ length: BOARD_SIZE }, (_, r) =>
    Array.from({ length: BOARD_SIZE }, (_, c) => getPremiumSquare(r, c)),
  );
}

export function createEmptyBoard(): Array<Array<PlacedTile | null>> {
  return Array.from({ length: BOARD_SIZE }, () =>
    Array.from({ length: BOARD_SIZE }, () => null),
  );
}

/**
 * Standard 100-tile English Scrabble distribution: [letter, count, points].
 * "?" denotes a blank wildcard tile (0 points).
 */
export const TILE_DISTRIBUTION: ReadonlyArray<readonly [string, number, number]> = [
  ["A", 9, 1],
  ["B", 2, 3],
  ["C", 2, 3],
  ["D", 4, 2],
  ["E", 12, 1],
  ["F", 2, 4],
  ["G", 3, 2],
  ["H", 2, 4],
  ["I", 9, 1],
  ["J", 1, 8],
  ["K", 1, 5],
  ["L", 4, 1],
  ["M", 2, 3],
  ["N", 6, 1],
  ["O", 8, 1],
  ["P", 2, 3],
  ["Q", 1, 10],
  ["R", 6, 1],
  ["S", 4, 1],
  ["T", 6, 1],
  ["U", 4, 1],
  ["V", 2, 4],
  ["W", 2, 4],
  ["X", 1, 8],
  ["Y", 2, 4],
  ["Z", 1, 10],
  ["?", 2, 0],
];

export function createOrderedTileBag(): Tile[] {
  const tiles: Tile[] = [];
  let id = 0;
  for (const [letter, count, points] of TILE_DISTRIBUTION) {
    for (let i = 0; i < count; i++) {
      tiles.push({ id: id++, letter, points });
    }
  }
  return tiles;
}
