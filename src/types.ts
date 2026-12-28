export type RoomStatus = "LOBBY" | "ACTIVE" | "FINISHED" | "CANCELLED";

export type LedgerEntryType = "BUY_IN" | "REFUND" | "SETTLEMENT_OUT";

export type SettlementClaimStatus = "PENDING" | "PROCESSING" | "CLAIMED_NOTE" | "MELTING" | "CONFIRMED" | "FAILED";

export type PayoutMethod = "NOTE" | "MELT";

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface UserSession {
  token: string;
  pubkey: string;
  createdAt: number;
  expiresAt: number;
}

export interface Tile {
  /** Unique tile ID within the match (0..99). */
  id: number;
  /** Letter printed on the tile: "A".."Z", or "?" for a blank wildcard tile. */
  letter: string;
  /** Point value (0 for blank tiles). */
  points: number;
}

export interface PlacedTile {
  row: number;
  col: number;
  tileId: number;
  /** Original tile letter ("A".."Z" or "?"). */
  letter: string;
  /** Assigned display letter ("A".."Z"). Equals letter for non-blank tiles. */
  displayLetter: string;
  points: number;
  isBlank: boolean;
  /** Pubkey of the player who placed it. */
  placedBy: string;
  turnNumber: number;
}

export interface TilePlacementInput {
  row: number;
  col: number;
  tileId: number;
  /** Required when placing a blank ("?") tile. */
  assignedLetter?: string;
}

export interface PlayerState {
  pubkey: string;
  displayName: string;
  funded: boolean;
  fundingSource: string | null;
  fundingRef: string | null;
  seatIndex: number;
  score: number;
  rack: Tile[];
  conceded: boolean;
  timeoutStrikes: number;
  joinedAt: number;
}

export interface WordPlayRecord {
  word: string;
  score: number;
  isMain: boolean;
  cells: Array<{ row: number; col: number }>;
}

export interface TurnActionLog {
  seq: number;
  timestamp: number;
  actorPubkey: string;
  type: "ROOM" | "PLAY" | "PASS" | "EXCHANGE" | "TIMEOUT" | "CONCEDE" | "END" | "SETTLE";
  summary: string;
  words?: WordPlayRecord[];
  pointsDelta?: number;
}

export interface LastMoveHighlight {
  turnNumber: number;
  actorPubkey: string;
  cells: Array<{ row: number; col: number }>;
  words: WordPlayRecord[];
  totalScore: number;
  usedBingo: boolean;
}

export interface GameState {
  /** 15×15 board grid; null when empty. */
  board: Array<Array<PlacedTile | null>>;
  /** Remaining tile bag (top of stack is drawn via pop or shift; we shift from index 0). */
  bag: Tile[];
  /** Initial shuffled bag order (tile letters) recorded for post-game provable fairness verification. */
  initialBagOrder: string[];
  players: PlayerState[];
  currentPlayerIndex: number;
  turnNumber: number;
  turnStartedAt: number;
  consecutivePasses: number;
  /** True once at least one valid move has been placed on the center star. */
  firstMoveDone: boolean;
  lastMove: LastMoveHighlight | null;
  winnerPubkey: string | null;
  endReason: string | null;
  exchangeCount: number;
  logs: TurnActionLog[];
  nextLogSeq: number;
}

export interface RoomRecord {
  id: string;
  code: string;
  name: string;
  hostPubkey: string;
  status: RoomStatus;
  buyInGrains: bigint;
  maxPlayers: number;
  state: GameState;
  fairness: {
    serverSeed: string;
    serverSeedHash: string;
    clientSeed: string | null;
    nonce: number;
    shuffles: Array<{ nonce: number; label: string; count: number }>;
  };
  createdAt: number;
  updatedAt: number;
}

export interface LedgerEntry {
  roomId: string;
  seq: number;
  entryType: LedgerEntryType;
  fromAccount: string;
  toAccount: string;
  amountGrains: bigint;
  memo: string;
  idempotencyKey: string | null;
  createdAt: number;
}

export interface DepositRecord {
  id: string;
  roomId: string;
  pubkey: string;
  method: "QUOTE" | "NOTE";
  quoteId: string | null;
  depositAddress: string | null;
  noteHash: string | null;
  amountGrains: bigint;
  status: "PENDING" | "PAID" | "CREDITED" | "REJECTED";
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SettlementRecord {
  id: string;
  roomId: string;
  pubkey: string;
  reason: "GAME_WIN" | "REFUND";
  amountGrains: bigint;
  finalScore: number;
  rank: number;
  payoutMethod: PayoutMethod | null;
  payoutNote: string | null;
  meltAddress: string | null;
  meltQuoteId: string | null;
  meltTxid: string | null;
  meltConfirmations: number;
  status: SettlementClaimStatus;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}
