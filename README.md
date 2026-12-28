# Scrubble

Multiplayer Scrabble-style word game using **NIP-07 (`window.nostr`)** browser-extension authentication and **`scruple-mint`** eCash buy-ins over the Scruple (`XSL` / `℈`) stack.

> **WARNING: Experimental & Unaudited Mint**
>
> `scruple-mint` is experimental, unaudited software. Keep buy-in soft caps conservative (`MAX_BUY_IN_GRAINS`), never deposit more `XSL` than you can afford to lose, and use `MINT_MODE=mock` for local testing.

## Stack

- **Backend:** Node.js (`>= 22.13`) with native TypeScript execution, `node:http`, Server-Sent Events (SSE), and built-in `node:sqlite` (`DatabaseSync`) persistence.
- **Auth:** Pure-TypeScript BIP-340 Schnorr signature verification for NIP-07 (`window.nostr`) challenge-response login (event kind `27235`).
- **Dictionary:** Self-contained uppercase A–Z wordlist (`src/game/words.txt`, 63k+ words including standard 2-letter Scrabble words).
- **Provably Fair RNG:** Commit-reveal SHA-256 server seed + player `clientSeed` driving rejection-sampled HMAC-SHA256 Fisher-Yates tile bag shuffles, verifiable in the browser with Web Crypto API.
- **eCash Boundary:** Isolated `src/mint/client.ts` targeting `scruple-mint` via `scruple-cash` or `/v1/*` HTTP API, plus `MockMintClient`.
- **Frontend:** Vanilla HTML/CSS/JS SPA (`public/`) + `/admin` console.
- **Zero runtime npm dependencies.**

## Quick Start

```bash
cp .env.example .env
npm start
```

Open `http://127.0.0.1:3001` in a browser with a NIP-07 extension (e.g. Alby or nos2x).

Run tests:

```bash
npm test
```

## Economy & Conservation

- `1 XSL (℈)` = `100,000,000 grains`
- Dust floor (`DUST_FLOOR_GRAINS`): `5,000 grains`
- Default buy-in: `1,000,000 grains` (`0.01 XSL`)
- Incoming `scashA...` bearer notes are swapped on receipt at the mint before any ledger balance is credited.
- At match end, the exact room buy-in pool is consolidated into `MATCH_POOL` and distributed proportionally to final scores using largest-remainder integer math (`sum(payouts) === totalBuyIns` to the exact grain). Forfeit wins award the full pool to the remaining active player.
- Cancelled lobby rooms and lobby departures issue full buy-in refunds.
