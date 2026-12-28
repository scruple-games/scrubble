/**
 * Provably-fair commit-reveal randomness for Scrubble.
 *
 * Uses HMAC-SHA256(serverSeed, `${clientSeed}:shuffle:${label}:${i}:${round}`)
 * with rejection sampling for unbiased Fisher-Yates tile bag shuffles.
 *
 * Lifecycle:
 *   1. At room creation, server generates a 32-byte CSPRNG `serverSeed` and publishes
 *      `serverSeedHash = SHA-256(serverSeed)` immediately.
 *   2. At game start, `clientSeed = SHA-256(roomCode + ":" + sortedPubkeys.join(","))`
 *      locks the seed with player identities; the 100-tile bag is deterministically
 *      shuffled using the combined seeds.
 *   3. Every tile exchange re-shuffles deterministically using `label = "exchange:<nonce>"`.
 *   4. Once the match ends (`FINISHED` or `CANCELLED`), `serverSeed` is revealed so
 *      anyone can independently verify the commitment and initial bag order in the browser.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";

export interface ShuffleProofEntry {
  nonce: number;
  label: string;
  count: number;
}

export interface PublicRoomFairness {
  serverSeedHash: string;
  serverSeed: string | null;
  revealed: boolean;
  clientSeed: string | null;
  nonce: number;
  shuffles: ShuffleProofEntry[];
  initialBagOrder: string[] | null;
}

export function generateServerSeed(): { serverSeed: string; serverSeedHash: string } {
  const serverSeed = randomBytes(32).toString("hex");
  const serverSeedHash = sha256Hex(serverSeed);
  return { serverSeed, serverSeedHash };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeClientSeed(roomCode: string, playerPubkeys: readonly string[]): string {
  const sorted = [...playerPubkeys].map((p) => p.toLowerCase()).sort();
  return sha256Hex(`${roomCode.toUpperCase()}:${sorted.join(",")}`);
}

export function hmacSha256Bytes(keyHex: string, message: string): Buffer {
  return createHmac("sha256", keyHex).update(message, "utf8").digest();
}

/**
 * Deterministic Fisher-Yates shuffle driven by HMAC-SHA256 with rejection sampling.
 */
export function deriveFairShuffle(
  serverSeed: string,
  clientSeed: string,
  label: string,
  length: number,
): number[] {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const range = i + 1;
    const limit = Math.floor(256 / range) * range;
    let pick = 0;
    let found = false;
    for (let round = 0; round < 32 && !found; round++) {
      const buf = hmacSha256Bytes(serverSeed, `${clientSeed}:shuffle:${label}:${i}:${round}`);
      for (let k = 0; k < buf.length; k++) {
        if (buf[k] < limit) {
          pick = buf[k] % range;
          found = true;
          break;
        }
      }
    }
    [arr[i], arr[pick]] = [arr[pick], arr[i]];
  }
  return arr;
}
