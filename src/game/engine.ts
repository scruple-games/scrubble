/**
 * Authoritative Scrabble rules engine for Scrubble.
 * All mutations validate turn ownership, tile ownership, board geometry,
 * dictionary membership, scoring (with premium squares only on newly placed
 * tiles), bingo bonus (+50), tile draws, and end-game adjustments.
 */

import type {
  GameState,
  PlacedTile,
  PlayerState,
  RoomRecord,
  Tile,
  TilePlacementInput,
  TurnActionLog,
  WordPlayRecord,
} from "../types.ts";
import {
  BINGO_BONUS,
  BOARD_SIZE,
  CENTER_COL,
  CENTER_ROW,
  createEmptyBoard,
  createOrderedTileBag,
  getPremiumSquare,
  RACK_SIZE,
} from "./board.ts";
import { isValidWord } from "./dictionary.ts";
import { computeClientSeed, deriveFairShuffle } from "./fairness.ts";

export class GameRuleError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "GameRuleError";
    this.status = status;
  }
}

export function createInitialGameState(now = Math.floor(Date.now() / 1000)): GameState {
  return {
    board: createEmptyBoard(),
    bag: [],
    initialBagOrder: [],
    players: [],
    currentPlayerIndex: 0,
    turnNumber: 0,
    turnStartedAt: now,
    consecutivePasses: 0,
    firstMoveDone: false,
    lastMove: null,
    winnerPubkey: null,
    endReason: null,
    exchangeCount: 0,
    logs: [],
    nextLogSeq: 1,
  };
}

export function pushLog(
  state: GameState,
  entry: Omit<TurnActionLog, "seq" | "timestamp">,
  now = Math.floor(Date.now() / 1000),
): void {
  state.logs.push({
    ...entry,
    seq: state.nextLogSeq++,
    timestamp: now,
  });
  if (state.logs.length > 200) {
    state.logs = state.logs.slice(-200);
  }
}

function getActivePlayers(state: GameState): PlayerState[] {
  return state.players.filter((p) => !p.conceded);
}

function drawTiles(bag: Tile[], count: number): Tile[] {
  const n = Math.min(count, bag.length);
  return bag.splice(0, n);
}

function shuffleArrayWithSeed<T>(items: T[], serverSeed: string, clientSeed: string, label: string): T[] {
  const indices = deriveFairShuffle(serverSeed, clientSeed, label, items.length);
  return indices.map((i) => items[i]);
}

function advanceToNextPlayer(state: GameState, now: number): void {
  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (state.currentPlayerIndex + offset) % n;
    if (!state.players[idx].conceded) {
      state.currentPlayerIndex = idx;
      state.turnNumber += 1;
      state.turnStartedAt = now;
      return;
    }
  }
}

export function determineWinnerPubkey(state: GameState): string | null {
  const active = getActivePlayers(state);
  const candidates = active.length > 0 ? active : state.players;
  if (candidates.length === 0) return null;
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    const p = candidates[i];
    if (p.score > best.score) {
      best = p;
    }
  }
  return best.pubkey;
}

export function finishGame(room: RoomRecord, reason: string, now = Math.floor(Date.now() / 1000)): void {
  room.status = "FINISHED";
  room.state.endReason = reason;
  room.state.winnerPubkey = determineWinnerPubkey(room.state);
  room.updatedAt = now;
  const winner = room.state.players.find((p) => p.pubkey === room.state.winnerPubkey);
  pushLog(
    room.state,
    {
      actorPubkey: room.state.winnerPubkey ?? "SYSTEM",
      type: "END",
      summary: winner
        ? `Game over: ${reason}. Winner: ${winner.displayName} (${winner.score} pts).`
        : `Game over: ${reason}.`,
    },
    now,
  );
}

export function startGame(room: RoomRecord, now = Math.floor(Date.now() / 1000)): void {
  if (room.status !== "LOBBY") {
    throw new GameRuleError("Room has already started or ended", 409);
  }
  if (room.state.players.length < 2) {
    throw new GameRuleError("At least 2 players are required to start");
  }
  if (!room.state.players.every((p) => p.funded)) {
    throw new GameRuleError("All players must fund their buy-in before starting");
  }

  const clientSeed = computeClientSeed(
    room.code,
    room.state.players.map((p) => p.pubkey),
  );
  room.fairness.clientSeed = clientSeed;
  room.fairness.nonce = 0;

  const ordered = createOrderedTileBag();
  const shuffled = shuffleArrayWithSeed(ordered, room.fairness.serverSeed, clientSeed, "bag");
  room.fairness.shuffles.push({ nonce: 0, label: "bag", count: shuffled.length });
  room.fairness.nonce = 1;

  room.state.initialBagOrder = shuffled.map((t) => t.letter);
  room.state.bag = shuffled;

  // Assign turn order deterministically via seat shuffle? Keep join order so host sees seat 0.
  for (let i = 0; i < room.state.players.length; i++) {
    const p = room.state.players[i];
    p.seatIndex = i;
    p.score = 0;
    p.conceded = false;
    p.timeoutStrikes = 0;
    p.rack = drawTiles(room.state.bag, RACK_SIZE);
  }

  room.state.currentPlayerIndex = 0;
  room.state.turnNumber = 1;
  room.state.turnStartedAt = now;
  room.state.consecutivePasses = 0;
  room.state.firstMoveDone = false;
  room.state.lastMove = null;
  room.state.winnerPubkey = null;
  room.state.endReason = null;
  room.state.exchangeCount = 0;
  room.status = "ACTIVE";
  room.updatedAt = now;

  pushLog(
    room.state,
    {
      actorPubkey: room.hostPubkey,
      type: "ROOM",
      summary: `Match started with ${room.state.players.length} players. ${room.state.bag.length} tiles remain in bag.`,
    },
    now,
  );
}

export interface ScoredMovePreview {
  valid: boolean;
  error?: string;
  words: WordPlayRecord[];
  totalScore: number;
  usedBingo: boolean;
  placedTiles: PlacedTile[];
}

/**
 * Pure validation and scoring of a proposed tile placement.
 * Does NOT mutate room state. Used for both live previews and authoritative moves.
 */
export function validateAndScorePlacements(
  state: GameState,
  player: PlayerState,
  placements: readonly TilePlacementInput[],
  wordChecker: (word: string) => boolean = isValidWord,
): ScoredMovePreview {
  if (!Array.isArray(placements) || placements.length === 0) {
    return { valid: false, error: "Place at least one tile.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
  }
  if (placements.length > RACK_SIZE) {
    return { valid: false, error: `Cannot place more than ${RACK_SIZE} tiles.`, words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
  }

  const rackById = new Map<number, Tile>();
  for (const t of player.rack) rackById.set(t.id, t);

  const usedTileIds = new Set<number>();
  const usedCoords = new Set<string>();
  const placedMap = new Map<string, PlacedTile>();
  const placedTiles: PlacedTile[] = [];

  for (const p of placements) {
    if (
      !Number.isInteger(p.row) || !Number.isInteger(p.col) ||
      p.row < 0 || p.row >= BOARD_SIZE || p.col < 0 || p.col >= BOARD_SIZE
    ) {
      return { valid: false, error: "Tile coordinates are out of bounds.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    const coordKey = `${p.row},${p.col}`;
    if (usedCoords.has(coordKey)) {
      return { valid: false, error: "Multiple tiles cannot occupy the same square.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    if (state.board[p.row][p.col] !== null) {
      return { valid: false, error: `Square (${p.row + 1}, ${p.col + 1}) is already occupied.`, words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    if (usedTileIds.has(p.tileId)) {
      return { valid: false, error: "Duplicate tile ID in move.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    const tile = rackById.get(p.tileId);
    if (!tile) {
      return { valid: false, error: "Tile is not in your rack.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    const isBlank = tile.letter === "?";
    let displayLetter = tile.letter;
    if (isBlank) {
      const assigned = (p.assignedLetter ?? "").trim().toUpperCase();
      if (!/^[A-Z]$/.test(assigned)) {
        return { valid: false, error: "Blank tile must be assigned a letter A-Z.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
      }
      displayLetter = assigned;
    }

    usedCoords.add(coordKey);
    usedTileIds.add(p.tileId);
    const placed: PlacedTile = {
      row: p.row,
      col: p.col,
      tileId: tile.id,
      letter: tile.letter,
      displayLetter,
      points: tile.points,
      isBlank,
      placedBy: player.pubkey,
      turnNumber: state.turnNumber,
    };
    placedMap.set(coordKey, placed);
    placedTiles.push(placed);
  }

  // Must share a single row or single column
  const rows = new Set(placedTiles.map((t) => t.row));
  const cols = new Set(placedTiles.map((t) => t.col));
  if (rows.size > 1 && cols.size > 1) {
    return { valid: false, error: "All tiles in a turn must be in a single row or column.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
  }

  const getCell = (r: number, c: number): PlacedTile | null => {
    if (r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) return null;
    return placedMap.get(`${r},${c}`) ?? state.board[r][c];
  };

  // First move must cover center star and be at least 2 letters
  if (!state.firstMoveDone) {
    const coversCenter = placedMap.has(`${CENTER_ROW},${CENTER_COL}`);
    if (!coversCenter) {
      return { valid: false, error: "The first word must cover the center star (H8).", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
    if (placedTiles.length < 2) {
      return { valid: false, error: "The first word must be at least 2 letters long.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
  } else {
    // Must connect to at least one existing tile
    let touchesExisting = false;
    for (const t of placedTiles) {
      const neighbors = [
        [t.row - 1, t.col],
        [t.row + 1, t.col],
        [t.row, t.col - 1],
        [t.row, t.col + 1],
      ];
      for (const [nr, nc] of neighbors) {
        if (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && state.board[nr][nc] !== null) {
          touchesExisting = true;
          break;
        }
      }
      if (touchesExisting) break;
    }
    if (!touchesExisting) {
      return { valid: false, error: "New tiles must connect to existing tiles on the board.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
    }
  }

  // Determine main orientation
  let isHorizontal = rows.size === 1;
  if (placedTiles.length === 1) {
    const t = placedTiles[0];
    const hasHoriz = getCell(t.row, t.col - 1) !== null || getCell(t.row, t.col + 1) !== null;
    const hasVert = getCell(t.row - 1, t.col) !== null || getCell(t.row + 1, t.col) !== null;
    if (hasHoriz) isHorizontal = true;
    else if (hasVert) isHorizontal = false;
  }

  // Check contiguity between min and max coordinate along main axis
  if (isHorizontal) {
    const row = placedTiles[0].row;
    const minC = Math.min(...placedTiles.map((t) => t.col));
    const maxC = Math.max(...placedTiles.map((t) => t.col));
    for (let c = minC; c <= maxC; c++) {
      if (getCell(row, c) === null) {
        return { valid: false, error: "Tiles must form a continuous line with no gaps.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
      }
    }
  } else {
    const col = placedTiles[0].col;
    const minR = Math.min(...placedTiles.map((t) => t.row));
    const maxR = Math.max(...placedTiles.map((t) => t.row));
    for (let r = minR; r <= maxR; r++) {
      if (getCell(r, col) === null) {
        return { valid: false, error: "Tiles must form a continuous line with no gaps.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
      }
    }
  }

  const collectWord = (startR: number, startC: number, dr: number, dc: number, isMain: boolean): WordPlayRecord | null => {
    let r = startR;
    let c = startC;
    while (getCell(r - dr, c - dc) !== null) {
      r -= dr;
      c -= dc;
    }
    const cells: Array<{ row: number; col: number }> = [];
    let word = "";
    let letterSum = 0;
    let wordMultiplier = 1;
    while (true) {
      const cell = getCell(r, c);
      if (!cell) break;
      cells.push({ row: r, col: c });
      word += cell.displayLetter;
      const isNew = placedMap.has(`${r},${c}`);
      let pts = cell.points;
      if (isNew) {
        const prem = getPremiumSquare(r, c);
        if (prem === "DL") pts *= 2;
        else if (prem === "TL") pts *= 3;
        else if (prem === "DW") wordMultiplier *= 2;
        else if (prem === "TW") wordMultiplier *= 3;
      }
      letterSum += pts;
      r += dr;
      c += dc;
    }
    if (cells.length < 2) return null;
    return {
      word,
      score: letterSum * wordMultiplier,
      isMain,
      cells,
    };
  };

  const words: WordPlayRecord[] = [];
  const mainDr = isHorizontal ? 0 : 1;
  const mainDc = isHorizontal ? 1 : 0;
  const mainWord = collectWord(placedTiles[0].row, placedTiles[0].col, mainDr, mainDc, true);
  if (mainWord) words.push(mainWord);

  // Collect perpendicular cross words for every newly placed tile
  const crossDr = isHorizontal ? 1 : 0;
  const crossDc = isHorizontal ? 0 : 1;
  for (const t of placedTiles) {
    const cross = collectWord(t.row, t.col, crossDr, crossDc, false);
    if (cross) words.push(cross);
  }

  if (words.length === 0) {
    return { valid: false, error: "Move must form a word of at least 2 letters.", words: [], totalScore: 0, usedBingo: false, placedTiles: [] };
  }

  // Validate all formed words against dictionary
  const invalidWords: string[] = [];
  for (const w of words) {
    if (!wordChecker(w.word)) {
      invalidWords.push(w.word);
    }
  }
  if (invalidWords.length > 0) {
    return {
      valid: false,
      error: `Not in dictionary: ${invalidWords.join(", ")}`,
      words,
      totalScore: 0,
      usedBingo: false,
      placedTiles,
    };
  }

  const usedBingo = placedTiles.length === RACK_SIZE;
  const totalScore = words.reduce((sum, w) => sum + w.score, 0) + (usedBingo ? BINGO_BONUS : 0);

  return {
    valid: true,
    words,
    totalScore,
    usedBingo,
    placedTiles,
  };
}

function assertCurrentPlayer(room: RoomRecord, pubkey: string): PlayerState {
  if (room.status !== "ACTIVE") {
    throw new GameRuleError("Game is not currently active", 409);
  }
  const current = room.state.players[room.state.currentPlayerIndex];
  if (!current || current.pubkey !== pubkey) {
    throw new GameRuleError("It is not your turn", 403);
  }
  if (current.conceded) {
    throw new GameRuleError("You have already conceded", 403);
  }
  return current;
}

export function playWord(
  room: RoomRecord,
  pubkey: string,
  placements: readonly TilePlacementInput[],
  wordChecker: (word: string) => boolean = isValidWord,
  now = Math.floor(Date.now() / 1000),
): { words: WordPlayRecord[]; totalScore: number; usedBingo: boolean; gameEnded: boolean } {
  const player = assertCurrentPlayer(room, pubkey);
  const result = validateAndScorePlacements(room.state, player, placements, wordChecker);
  if (!result.valid) {
    throw new GameRuleError(result.error ?? "Invalid move");
  }

  // Commit tiles to board
  const placedIds = new Set<number>();
  for (const pt of result.placedTiles) {
    room.state.board[pt.row][pt.col] = pt;
    placedIds.add(pt.tileId);
  }

  // Remove played tiles from rack and refill from bag
  player.rack = player.rack.filter((t) => !placedIds.has(t.id));
  const drawn = drawTiles(room.state.bag, RACK_SIZE - player.rack.length);
  player.rack.push(...drawn);

  player.score += result.totalScore;
  player.timeoutStrikes = 0;
  room.state.firstMoveDone = true;
  room.state.consecutivePasses = 0;
  room.state.lastMove = {
    turnNumber: room.state.turnNumber,
    actorPubkey: player.pubkey,
    cells: result.placedTiles.map((t) => ({ row: t.row, col: t.col })),
    words: result.words,
    totalScore: result.totalScore,
    usedBingo: result.usedBingo,
  };

  const wordList = result.words.map((w) => `${w.word} (${w.score})`).join(", ");
  const bingoNote = result.usedBingo ? " [BINGO +50!]" : "";
  pushLog(
    room.state,
    {
      actorPubkey: player.pubkey,
      type: "PLAY",
      summary: `${player.displayName} played ${wordList}${bingoNote} for +${result.totalScore} pts.`,
      words: result.words,
      pointsDelta: result.totalScore,
    },
    now,
  );

  // Check end-game condition: empty bag & empty rack
  let gameEnded = false;
  if (room.state.bag.length === 0 && player.rack.length === 0) {
    let bonus = 0;
    for (const opp of room.state.players) {
      if (opp.pubkey === player.pubkey) continue;
      const penalty = opp.rack.reduce((s, t) => s + t.points, 0);
      opp.score -= penalty;
      bonus += penalty;
    }
    player.score += bonus;
    if (bonus > 0) {
      pushLog(
        room.state,
        {
          actorPubkey: player.pubkey,
          type: "PLAY",
          summary: `${player.displayName} went out and collected +${bonus} pts from opponents' remaining tiles.`,
          pointsDelta: bonus,
        },
        now,
      );
    }
    finishGame(room, `${player.displayName} played out their rack`, now);
    gameEnded = true;
  } else {
    advanceToNextPlayer(room.state, now);
    room.updatedAt = now;
  }

  return {
    words: result.words,
    totalScore: result.totalScore,
    usedBingo: result.usedBingo,
    gameEnded,
  };
}

export function passTurn(
  room: RoomRecord,
  pubkey: string,
  now = Math.floor(Date.now() / 1000),
): { gameEnded: boolean } {
  const player = assertCurrentPlayer(room, pubkey);
  room.state.consecutivePasses += 1;
  pushLog(
    room.state,
    {
      actorPubkey: player.pubkey,
      type: "PASS",
      summary: `${player.displayName} passed their turn.`,
    },
    now,
  );

  const activeCount = getActivePlayers(room.state).length;
  const passLimit = Math.max(2, activeCount * 2);
  if (room.state.consecutivePasses >= passLimit) {
    // Standard end-of-game penalty: deduct remaining rack tile points
    for (const p of room.state.players) {
      if (p.conceded) continue;
      const penalty = p.rack.reduce((s, t) => s + t.points, 0);
      p.score -= penalty;
    }
    finishGame(room, `${passLimit} consecutive scoreless turns`, now);
    return { gameEnded: true };
  }

  advanceToNextPlayer(room.state, now);
  room.updatedAt = now;
  return { gameEnded: false };
}

export function exchangeTiles(
  room: RoomRecord,
  pubkey: string,
  tileIds: readonly number[],
  now = Math.floor(Date.now() / 1000),
): { exchangedCount: number; gameEnded: boolean } {
  const player = assertCurrentPlayer(room, pubkey);
  if (!Array.isArray(tileIds) || tileIds.length === 0) {
    throw new GameRuleError("Select at least one tile to exchange.");
  }
  if (room.state.bag.length < RACK_SIZE) {
    throw new GameRuleError(`Cannot exchange when fewer than ${RACK_SIZE} tiles remain in the bag.`);
  }
  const uniqueIds = new Set(tileIds);
  if (uniqueIds.size !== tileIds.length) {
    throw new GameRuleError("Duplicate tile IDs in exchange request.");
  }

  const returning: Tile[] = [];
  const keeping: Tile[] = [];
  for (const t of player.rack) {
    if (uniqueIds.has(t.id)) returning.push(t);
    else keeping.push(t);
  }
  if (returning.length !== uniqueIds.size) {
    throw new GameRuleError("One or more selected tiles are not in your rack.");
  }

  // Draw fresh tiles first, then put returned tiles back and deterministically re-shuffle
  const drawn = drawTiles(room.state.bag, returning.length);
  player.rack = [...keeping, ...drawn];
  const combinedBag = [...room.state.bag, ...returning];

  const nonce = room.fairness.nonce++;
  const label = `exchange:${nonce}`;
  const clientSeed = room.fairness.clientSeed ?? computeClientSeed(room.code, room.state.players.map((p) => p.pubkey));
  room.state.bag = shuffleArrayWithSeed(combinedBag, room.fairness.serverSeed, clientSeed, label);
  room.fairness.shuffles.push({ nonce, label, count: room.state.bag.length });

  room.state.exchangeCount += 1;
  room.state.consecutivePasses += 1;
  player.timeoutStrikes = 0;

  pushLog(
    room.state,
    {
      actorPubkey: player.pubkey,
      type: "EXCHANGE",
      summary: `${player.displayName} exchanged ${returning.length} tile${returning.length === 1 ? "" : "s"}.`,
    },
    now,
  );

  const activeCount = getActivePlayers(room.state).length;
  const passLimit = Math.max(2, activeCount * 2);
  if (room.state.consecutivePasses >= passLimit) {
    for (const p of room.state.players) {
      if (p.conceded) continue;
      p.score -= p.rack.reduce((s, t) => s + t.points, 0);
    }
    finishGame(room, `${passLimit} consecutive scoreless turns`, now);
    return { exchangedCount: returning.length, gameEnded: true };
  }

  advanceToNextPlayer(room.state, now);
  room.updatedAt = now;
  return { exchangedCount: returning.length, gameEnded: false };
}

export function concedeGame(
  room: RoomRecord,
  pubkey: string,
  reason = "conceded",
  now = Math.floor(Date.now() / 1000),
): { gameEnded: boolean } {
  if (room.status !== "ACTIVE") {
    throw new GameRuleError("Game is not active", 409);
  }
  const player = room.state.players.find((p) => p.pubkey === pubkey);
  if (!player) {
    throw new GameRuleError("Player is not in this room", 404);
  }
  if (player.conceded) {
    throw new GameRuleError("Player has already conceded", 409);
  }

  const wasCurrent = room.state.players[room.state.currentPlayerIndex]?.pubkey === pubkey;
  player.conceded = true;
  pushLog(
    room.state,
    {
      actorPubkey: player.pubkey,
      type: "CONCEDE",
      summary: `${player.displayName} ${reason}.`,
    },
    now,
  );

  const active = getActivePlayers(room.state);
  if (active.length <= 1) {
    const winner = active[0];
    if (winner) {
      room.status = "FINISHED";
      room.state.endReason = `${player.displayName} ${reason}`;
      room.state.winnerPubkey = winner.pubkey;
      room.updatedAt = now;
      pushLog(
        room.state,
        {
          actorPubkey: winner.pubkey,
          type: "END",
          summary: `Game over: ${winner.displayName} wins by forfeit.`,
        },
        now,
      );
    } else {
      finishGame(room, `${player.displayName} ${reason}`, now);
    }
    return { gameEnded: true };
  }

  if (wasCurrent) {
    advanceToNextPlayer(room.state, now);
  }
  room.updatedAt = now;
  return { gameEnded: false };
}

export function resolveTimeout(
  room: RoomRecord,
  turnTimeoutSecs: number,
  maxStrikes: number,
  abandonTimeoutSecs: number,
  now = Math.floor(Date.now() / 1000),
): { gameEnded: boolean; action: string } {
  if (room.status !== "ACTIVE") {
    throw new GameRuleError("Game is not active", 409);
  }
  const elapsed = now - room.state.turnStartedAt;
  if (elapsed >= abandonTimeoutSecs) {
    const current = room.state.players[room.state.currentPlayerIndex];
    if (current && !current.conceded) {
      const res = concedeGame(room, current.pubkey, "timed out (abandoned)", now);
      return { gameEnded: res.gameEnded, action: "ABANDON_CONCEDE" };
    }
  }
  if (elapsed < turnTimeoutSecs) {
    throw new GameRuleError(
      `Turn timer has not expired yet (${turnTimeoutSecs - elapsed}s remaining).`,
      409,
    );
  }
  const current = room.state.players[room.state.currentPlayerIndex];
  if (!current || current.conceded) {
    advanceToNextPlayer(room.state, now);
    room.updatedAt = now;
    return { gameEnded: false, action: "SKIP_CONCEDED" };
  }
  current.timeoutStrikes += 1;
  pushLog(
    room.state,
    {
      actorPubkey: current.pubkey,
      type: "TIMEOUT",
      summary: `${current.displayName} missed the turn timer (strike ${current.timeoutStrikes}/${maxStrikes}).`,
    },
    now,
  );
  if (current.timeoutStrikes >= maxStrikes) {
    const res = concedeGame(room, current.pubkey, `forfeited after ${maxStrikes} timeout strikes`, now);
    return { gameEnded: res.gameEnded, action: "STRIKEOUT_CONCEDE" };
  }
  advanceToNextPlayer(room.state, now);
  room.updatedAt = now;
  return { gameEnded: false, action: "TIMEOUT_PASS" };
}

/**
 * Serialize a RoomRecord into a viewer-safe JSON payload.
 * Hides opponents' rack tiles and the bag contents while the match is active.
 */
export function sanitizeRoomForViewer(room: RoomRecord, viewerPubkey: string | null) {
  const revealed = room.status === "FINISHED" || room.status === "CANCELLED";
  const currentPlayer = room.state.players[room.state.currentPlayerIndex] ?? null;

  return {
    id: room.id,
    code: room.code,
    name: room.name,
    hostPubkey: room.hostPubkey,
    status: room.status,
    buyInGrains: room.buyInGrains.toString(),
    poolGrains: (room.buyInGrains * BigInt(room.state.players.filter((p) => p.funded).length)).toString(),
    maxPlayers: room.maxPlayers,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    state: {
      board: room.state.board,
      bagCount: room.state.bag.length,
      currentPlayerIndex: room.state.currentPlayerIndex,
      currentPlayerPubkey: room.status === "ACTIVE" ? (currentPlayer?.pubkey ?? null) : null,
      turnNumber: room.state.turnNumber,
      turnStartedAt: room.state.turnStartedAt,
      consecutivePasses: room.state.consecutivePasses,
      firstMoveDone: room.state.firstMoveDone,
      lastMove: room.state.lastMove,
      winnerPubkey: room.state.winnerPubkey,
      endReason: room.state.endReason,
      exchangeCount: room.state.exchangeCount,
      logs: room.state.logs,
      players: room.state.players.map((p) => {
        const isSelf = viewerPubkey !== null && p.pubkey === viewerPubkey;
        return {
          pubkey: p.pubkey,
          displayName: p.displayName,
          funded: p.funded,
          fundingSource: p.fundingSource,
          seatIndex: p.seatIndex,
          score: p.score,
          rackCount: p.rack.length,
          rack: isSelf || revealed ? p.rack : null,
          conceded: p.conceded,
          timeoutStrikes: p.timeoutStrikes,
          joinedAt: p.joinedAt,
        };
      }),
    },
    fairness: {
      serverSeedHash: room.fairness.serverSeedHash,
      serverSeed: revealed ? room.fairness.serverSeed : null,
      revealed,
      clientSeed: room.fairness.clientSeed,
      nonce: room.fairness.nonce,
      shuffles: room.fairness.shuffles,
      initialBagOrder: revealed ? room.state.initialBagOrder : null,
    },
  };
}
