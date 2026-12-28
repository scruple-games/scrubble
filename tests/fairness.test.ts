import assert from "node:assert/strict";
import test from "node:test";
import { computeClientSeed, deriveFairShuffle, generateServerSeed, sha256Hex } from "../src/game/fairness.ts";

test("commit-reveal server seed hash matches SHA-256", () => {
  const { serverSeed, serverSeedHash } = generateServerSeed();
  assert.equal(serverSeed.length, 64);
  assert.equal(sha256Hex(serverSeed), serverSeedHash);
});

test("deriveFairShuffle is deterministic and produces a valid permutation", () => {
  const { serverSeed } = generateServerSeed();
  const clientSeed = computeClientSeed("SCRB01", ["b".repeat(64), "a".repeat(64)]);
  const clientSeedReordered = computeClientSeed("SCRB01", ["a".repeat(64), "b".repeat(64)]);
  assert.equal(clientSeed, clientSeedReordered);

  const a = deriveFairShuffle(serverSeed, clientSeed, "bag", 100);
  const b = deriveFairShuffle(serverSeed, clientSeed, "bag", 100);
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, 100);
});
