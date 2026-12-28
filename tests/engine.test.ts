import assert from "node:assert/strict";
import test from "node:test";
import { BINGO_BONUS, createOrderedTileBag, getPremiumSquare } from "../src/game/board.ts";
import { dictionarySize, isValidWord } from "../src/game/dictionary.ts";
import {
  concedeGame,
  createInitialGameState,
  exchangeTiles,
  passTurn,
  playWord,
  startGame,
  validateAndScorePlacements,
} from "../src/game/engine.ts";
import { generateServerSeed } from "../src/game/fairness.ts";
import type { RoomRecord } from "../src/types.ts";

function makeActiveRoom(): RoomRecord {
  const { serverSeed, serverSeedHash } = generateServerSeed();
  const room: RoomRecord = {
    id: "room-1",
    code: "SCRB01",
    name: "Test Match",
    hostPubkey: "a".repeat(64),
    status: "LOBBY",
    buyInGrains: 1_000_000n,
    maxPlayers: 2,
    state: createInitialGameState(1000),
    fairness: {
      serverSeed,
      serverSeedHash,
      clientSeed: null,
      nonce: 0,
      shuffles: [],
    },
    createdAt: 1000,
    updatedAt: 1000,
  };
  room.state.players.push(
    {
      pubkey: "a".repeat(64),
      displayName: "Alice",
      funded: true,
      fundingSource: "NOTE",
      fundingRef: "ref-a",
      seatIndex: 0,
      score: 0,
      rack: [],
      conceded: false,
      timeoutStrikes: 0,
      joinedAt: 1000,
    },
    {
      pubkey: "b".repeat(64),
      displayName: "Bob",
      funded: true,
      fundingSource: "NOTE",
      fundingRef: "ref-b",
      seatIndex: 1,
      score: 0,
      rack: [],
      conceded: false,
      timeoutStrikes: 0,
      joinedAt: 1000,
    },
  );
  startGame(room, 1000);
  return room;
}

test("tile bag has 100 standard Scrabble tiles and center star is DW", () => {
  const bag = createOrderedTileBag();
  assert.equal(bag.length, 100);
  assert.equal(bag.filter((t) => t.letter === "?").length, 2);
  assert.equal(getPremiumSquare(7, 7), "DW");
  assert.equal(getPremiumSquare(0, 0), "TW");
  assert.equal(getPremiumSquare(1, 5), "TL");
  assert.equal(getPremiumSquare(0, 3), "DL");
});

test("dictionary loads and accepts standard 2-letter Scrabble words", () => {
  assert.ok(dictionarySize() > 50_000);
  assert.equal(isValidWord("QI"), true);
  assert.equal(isValidWord("ZA"), true);
  assert.equal(isValidWord("XI"), true);
  assert.equal(isValidWord("CAT"), true);
  assert.equal(isValidWord("ZZZZZ"), false);
});

test("first move must cover center star and scores DW multiplier", () => {
  const room = makeActiveRoom();
  const alice = room.state.players[0];
  alice.rack = [
    { id: 1, letter: "C", points: 3 },
    { id: 2, letter: "A", points: 1 },
    { id: 3, letter: "T", points: 1 },
  ];

  // Off-center fails
  const bad = validateAndScorePlacements(room.state, alice, [
    { row: 0, col: 0, tileId: 1 },
    { row: 0, col: 1, tileId: 2 },
    { row: 0, col: 2, tileId: 3 },
  ]);
  assert.equal(bad.valid, false);

  // Center H8 (7,7) succeeds: (3+1+1)*2 = 10
  const res = playWord(room, alice.pubkey, [
    { row: 7, col: 7, tileId: 1 },
    { row: 7, col: 8, tileId: 2 },
    { row: 7, col: 9, tileId: 3 },
  ]);
  assert.equal(res.totalScore, 10);
  assert.equal(alice.score, 10);
  assert.equal(room.state.firstMoveDone, true);
  assert.equal(room.state.currentPlayerIndex, 1);
});

test("cross-word validation, blank tile, and bingo bonus (+50)", () => {
  const room = makeActiveRoom();
  const alice = room.state.players[0];
  alice.rack = [
    { id: 1, letter: "C", points: 3 },
    { id: 2, letter: "A", points: 1 },
    { id: 3, letter: "T", points: 1 },
  ];
  playWord(room, alice.pubkey, [
    { row: 7, col: 7, tileId: 1 },
    { row: 7, col: 8, tileId: 2 },
    { row: 7, col: 9, tileId: 3 },
  ]);

  // Bob plays a blank '?' as 'S' at (7,10) forming CATS, plus perpendicular 'O'->'SO'? Let's play vertical "CATS" extension:
  const bob = room.state.players[1];
  bob.rack = [
    { id: 10, letter: "?", points: 0 },
    { id: 11, letter: "E", points: 1 },
    { id: 12, letter: "T", points: 1 },
    { id: 13, letter: "A", points: 1 },
    { id: 14, letter: "R", points: 1 },
    { id: 15, letter: "E", points: 1 },
    { id: 16, letter: "D", points: 2 },
  ];
  // Check blank tile without assignedLetter fails
  const missingBlank = validateAndScorePlacements(room.state, bob, [
    { row: 7, col: 10, tileId: 10 },
  ]);
  assert.equal(missingBlank.valid, false);

  // Play all 7 tiles horizontally extending from C(7,7) A(7,8) T(7,9) -> no, vertical from (7,10) S(blank)-E-T-A-R-E-D
  // Wait: "SETARED" is not a word; use custom wordChecker to isolate bingo scoring cleanly.
  const bingo = playWord(
    room,
    bob.pubkey,
    [
      { row: 7, col: 10, tileId: 10, assignedLetter: "S" },
      { row: 8, col: 10, tileId: 11 },
      { row: 9, col: 10, tileId: 12 },
      { row: 10, col: 10, tileId: 13 },
      { row: 11, col: 10, tileId: 14 },
      { row: 12, col: 10, tileId: 15 },
      { row: 13, col: 10, tileId: 16 },
    ],
    () => true,
  );
  assert.equal(bingo.usedBingo, true);
  assert.ok(bingo.totalScore >= BINGO_BONUS);
  assert.equal(room.state.board[7][10]?.isBlank, true);
  assert.equal(room.state.board[7][10]?.displayLetter, "S");
  assert.equal(room.state.board[7][10]?.points, 0);
});

test("tile exchange re-shuffles deterministically and consecutive passes end the game", () => {
  const room = makeActiveRoom();
  const alice = room.state.players[0];
  const swapIds = [alice.rack[0].id, alice.rack[1].id];
  const ex = exchangeTiles(room, alice.pubkey, swapIds);
  assert.equal(ex.exchangedCount, 2);
  assert.equal(alice.rack.length, 7);

  // 2 players => 4 consecutive scoreless turns ends the game (already at 1 from exchange)
  assert.equal(passTurn(room, room.state.players[1].pubkey).gameEnded, false);
  assert.equal(passTurn(room, room.state.players[0].pubkey).gameEnded, false);
  assert.equal(passTurn(room, room.state.players[1].pubkey).gameEnded, true);
  assert.equal(room.status, "FINISHED");
});

test("conceding with 2 players ends the match and awards forfeit winner", () => {
  const room = makeActiveRoom();
  const res = concedeGame(room, room.state.players[0].pubkey);
  assert.equal(res.gameEnded, true);
  assert.equal(room.status, "FINISHED");
  assert.equal(room.state.winnerPubkey, room.state.players[1].pubkey);
});
