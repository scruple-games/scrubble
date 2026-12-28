import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { GameStore } from "../src/db/store.ts";
import { createInitialGameState } from "../src/game/engine.ts";
import { generateServerSeed } from "../src/game/fairness.ts";
import { appendLedgerEntry, POOL_EXTERNAL_ACCOUNT, verifyLedgerConservation } from "../src/game/ledger.ts";
import {
  claimSettlementAsNote,
  createLobbyRefund,
  distributePoolExact,
  settleFinishedRoom,
} from "../src/game/settlement.ts";
import { createMintClient } from "../src/mint/client.ts";
import type { RoomRecord } from "../src/types.ts";

test("distributePoolExact conserves every single grain across uneven scores", () => {
  const pool = 3_000_000n;
  const shares = distributePoolExact(pool, [17n, 11n, 5n]);
  assert.equal(shares.reduce((a, b) => a + b, 0n), pool);

  // All zero scores split evenly with exact remainder handling
  const even = distributePoolExact(1_000_001n, [0n, 0n, 0n]);
  assert.equal(even.reduce((a, b) => a + b, 0n), 1_000_001n);
});

test("settleFinishedRoom conserves buy-in pool and issues mock scashA payout note", async () => {
  const store = new GameStore(":memory:");
  const config = loadConfig();
  config.mintMode = "mock";
  const mint = createMintClient(config);

  const { serverSeed, serverSeedHash } = generateServerSeed();
  const room: RoomRecord = {
    id: "room-settle-1",
    code: "SETTLE",
    name: "Settlement Test",
    hostPubkey: "1".repeat(64),
    status: "FINISHED",
    buyInGrains: 1_000_000n,
    maxPlayers: 2,
    state: createInitialGameState(1000),
    fairness: { serverSeed, serverSeedHash, clientSeed: "c".repeat(64), nonce: 1, shuffles: [] },
    createdAt: 1000,
    updatedAt: 1000,
  };
  room.state.players.push(
    {
      pubkey: "1".repeat(64),
      displayName: "Alice",
      funded: true,
      fundingSource: "QUOTE",
      fundingRef: "q1",
      seatIndex: 0,
      score: 120,
      rack: [],
      conceded: false,
      timeoutStrikes: 0,
      joinedAt: 1000,
    },
    {
      pubkey: "2".repeat(64),
      displayName: "Bob",
      funded: true,
      fundingSource: "QUOTE",
      fundingRef: "q2",
      seatIndex: 1,
      score: 80,
      rack: [],
      conceded: false,
      timeoutStrikes: 0,
      joinedAt: 1000,
    },
  );
  store.createRoom(room);

  appendLedgerEntry(store, {
    roomId: room.id,
    entryType: "BUY_IN",
    fromAccount: POOL_EXTERNAL_ACCOUNT,
    toAccount: "1".repeat(64),
    amountGrains: 1_000_000n,
    memo: "Alice buy-in",
  });
  appendLedgerEntry(store, {
    roomId: room.id,
    entryType: "BUY_IN",
    fromAccount: POOL_EXTERNAL_ACCOUNT,
    toAccount: "2".repeat(64),
    amountGrains: 1_000_000n,
    memo: "Bob buy-in",
  });

  const settled = settleFinishedRoom(store, room, 2000);
  assert.equal(settled.length, 2);
  assert.equal(settled[0].amountGrains, 1_200_000n);
  assert.equal(settled[1].amountGrains, 800_000n);

  const check = verifyLedgerConservation(store, room.id);
  assert.equal(check.ok, true, check.errors.join("; "));
  assert.equal(check.expectedPool, 0n);

  const claimed = await claimSettlementAsNote(store, mint, settled[0].id, "1".repeat(64));
  assert.equal(claimed.status, "CLAIMED_NOTE");
  assert.ok(claimed.payoutNote && claimed.payoutNote.length > 10);

  store.close();
});

test("createLobbyRefund returns exact buy-in and keeps ledger balanced", () => {
  const store = new GameStore(":memory:");
  const { serverSeed, serverSeedHash } = generateServerSeed();
  const room: RoomRecord = {
    id: "room-refund-1",
    code: "REFUND",
    name: "Refund Test",
    hostPubkey: "1".repeat(64),
    status: "LOBBY",
    buyInGrains: 500_000n,
    maxPlayers: 2,
    state: createInitialGameState(1000),
    fairness: { serverSeed, serverSeedHash, clientSeed: null, nonce: 0, shuffles: [] },
    createdAt: 1000,
    updatedAt: 1000,
  };
  store.createRoom(room);
  appendLedgerEntry(store, {
    roomId: room.id,
    entryType: "BUY_IN",
    fromAccount: POOL_EXTERNAL_ACCOUNT,
    toAccount: "1".repeat(64),
    amountGrains: 500_000n,
    memo: "buy-in",
  });

  const refund = createLobbyRefund(store, room, "1".repeat(64), 1010);
  assert.equal(refund.amountGrains, 500_000n);
  assert.equal(refund.reason, "REFUND");

  const check = verifyLedgerConservation(store, room.id);
  assert.equal(check.ok, true, check.errors.join("; "));
  assert.equal(check.expectedPool, 0n);

  store.close();
});
