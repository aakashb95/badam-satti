export type Colour = 'red' | 'blue' | 'green' | 'gold';
export interface Card { id: string; colour: Colour; value: number }
export interface Pile { id: number; colour: Colour; value: number }
export type BotLevel = 'easy' | 'hard';
export type Phase = 'lobby' | 'countdown' | 'playing' | 'finished';
// Where a card of yours sits: the top of your stack, a row slot, or your open hand card.
export type Source = 'stack' | 'open' | `row:${number}`;

export interface PlayerState {
  name: string;
  bot: boolean;
  stackCount: number;
  connected: boolean;
  left: boolean;
  waiting: boolean;
  isYou: boolean;
  isHost: boolean;
  reconnectMs: number | null;
  total: number;
}

export interface RoundResult {
  round: number;
  winner: string | null;
  players: Array<{ name: string; bot: boolean; left: boolean; played: number; stackLeft: number; points: number; total: number }>;
}

export interface GameState {
  roomCode: string;
  phase: Phase;
  round: number;
  countdownMs: number | null;
  isHost: boolean;
  hostName: string | null;
  canStart: boolean;
  botLevel: BotLevel;
  minPlayers: number;
  maxPlayers: number;
  piles: Pile[];
  lastPlay: { seq: number; name: string; pileId: number; colour: Colour; value: number } | null;
  shuffleCount: number;
  result: RoundResult | null;
  you: {
    name: string;
    waiting: boolean;
    stackTop: Card | null;
    stackCount: number;
    row: Array<Card | null>;
    // The last three turned hand cards, oldest first; only the last one plays.
    openFan: Card[];
    openCount: number;
    handCount: number;
  } | null;
  players: PlayerState[];
}

export interface RoomSummary { roomCode: string; hostName: string | null; phase: Phase; seats: number; maxPlayers: number }
