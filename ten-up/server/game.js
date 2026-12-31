const crypto = require('crypto');

// Ten Up: everyone plays at once. Each player has their own 40 cards, 1 to 10
// in four colours. The middle holds shared piles: a 1 starts a pile, and a
// pile takes the next number of its colour until it reaches 10 and closes.
// The first player to empty their stack ends the round.
const COLOURS = ['red', 'blue', 'green', 'gold'];
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const STACK_SIZE = 10;
// Every player has a row of three open cards.
const ROW_SIZE = 3;
const FLIP_COUNT = 3;
const COUNTDOWN_MS = 3_000;
// When nobody has played for this long, every hand is shuffled.
const STALL_MS = 10_000;
// No one reacts to a pile changing faster than this.
const MIN_REACTION_MS = 150;
const REACTION_SLACK_MS = 50;
const TIE_MS = 20;
const SETTLE_MIN_MS = 30;
const SETTLE_MAX_MS = 300;
const SETTLE_UNKNOWN_RTT_MS = 150;
const RTT_SAMPLES = 10;
// Points: one for each card you put in the middle, minus two for each card
// left in your stack.
const STACK_PENALTY = 2;
const BOT_NAMES = ['Robo', 'Bolt', 'Chip'];
// How long a computer player takes for each move, in ms, at each level.
const BOT_DELAY = { easy: { min: 1_400, max: 2_400 }, hard: { min: 600, max: 1_100 } };

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

function shuffle(cards, random = Math.random) {
  const copy = [...cards];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

// One player's 40 cards. The owner is kept so the round can be scored.
function createDeck(owner) {
  return COLOURS.flatMap((colour) => Array.from({ length: 10 }, (_, index) => ({ id: `${owner}-${colour}-${index + 1}`, owner, colour, value: index + 1 })));
}

const publicCard = (card) => (card ? { id: card.id, colour: card.colour, value: card.value } : null);

class TenUpGame {
  constructor(roomCode, options = {}) {
    this.roomCode = roomCode;
    this.players = [];
    this.hostToken = null;
    this.phase = 'lobby';
    this.round = 0;
    this.countdownEndsAt = null;
    this.piles = [];
    this.nextPileId = 1;
    this.pending = new Map();
    this.lastPlayAt = 0;
    this.shuffleCount = 0;
    this.lastPlay = null;
    this.result = null;
    this.botLevel = BOT_DELAY[options.botLevel] ? options.botLevel : 'hard';
    this.shuffleDeck = options.shuffleDeck || ((cards) => shuffle(cards));
    this.random = options.random || Math.random;
  }

  player(id) {
    return this.players.find((item) => item.id === id) || null;
  }

  host() {
    return this.players.find((item) => item.sessionToken === this.hostToken) || null;
  }

  seated() {
    return this.players.filter((item) => !item.left);
  }

  // Seated and dealt in to this round.
  inRound() {
    return this.players.filter((item) => !item.left && !item.waiting);
  }

  isHostId(id) {
    const player = this.player(id);
    return Boolean(player && player.sessionToken === this.hostToken);
  }

  // Someone who joins while a round is on waits and is dealt in to the next.
  addPlayer(id, name, { sessionToken = crypto.randomUUID(), bot = false } = {}) {
    const seated = this.seated();
    if (seated.length >= MAX_PLAYERS) return { error: `This table is full. Up to ${MAX_PLAYERS} can play.` };
    if (seated.some((item) => item.name.toLowerCase() === name.toLowerCase())) return { error: 'Someone here already has that name.' };
    const player = {
      id, name, sessionToken, bot, connected: true, left: false, removeAt: null,
      waiting: this.phase === 'countdown' || this.phase === 'playing',
      stack: [], row: [], hand: [], open: [], played: 0, total: 0,
      rttSamples: [], seen: new Map(), nextBotAt: 0,
    };
    this.players.push(player);
    if (!bot && !this.host()) this.hostToken = sessionToken;
    return { player };
  }

  addBot(requesterId) {
    if (!this.isHostId(requesterId)) return { error: 'Only the host can add players.' };
    if (this.phase === 'countdown' || this.phase === 'playing') return { error: 'Add players between rounds.' };
    const taken = new Set(this.seated().map((item) => item.name));
    const name = BOT_NAMES.find((item) => !taken.has(item));
    if (!name) return { error: 'No more computer players.' };
    return this.addPlayer(`bot:${crypto.randomUUID()}`, name, { bot: true });
  }

  setBotLevel(requesterId, level) {
    if (!this.isHostId(requesterId)) return { error: 'Only the host can change this.' };
    if (!BOT_DELAY[level]) return { error: 'Pick Easy or Hard.' };
    if (this.phase === 'countdown' || this.phase === 'playing') return { error: 'Change it between rounds.' };
    this.botLevel = level;
    return { ok: true };
  }

  removeBot(requesterId, name) {
    if (!this.isHostId(requesterId)) return { error: 'Only the host can remove players.' };
    if (this.phase === 'countdown' || this.phase === 'playing') return { error: 'Remove players between rounds.' };
    const bot = this.seated().find((item) => item.bot && item.name === name);
    if (!bot) return { error: 'That player is not here.' };
    this.removePlayer(bot.sessionToken);
    return { ok: true };
  }

  reconnectPlayer(sessionToken, id) {
    const player = this.players.find((item) => item.sessionToken === sessionToken && !item.left && !item.bot);
    if (!player) return null;
    player.id = id;
    player.connected = true;
    player.removeAt = null;
    player.rttSamples = [];
    // The returning phone paints the piles afresh, so its reaction clock
    // starts from the next state it is sent.
    player.seen = new Map();
    return player;
  }

  disconnectPlayer(id, now, graceMs) {
    const player = this.player(id);
    if (!player || player.left || player.bot) return null;
    player.connected = false;
    player.removeAt = now + graceMs;
    this.dropPending(player);
    return player;
  }

  // Permanent departure: an explicit Leave, or the return window ran out.
  // Cards already in the middle stay there.
  removePlayer(sessionToken) {
    const index = this.players.findIndex((item) => item.sessionToken === sessionToken && !item.left);
    if (index < 0) return null;
    const player = this.players[index];
    this.dropPending(player);
    if (this.phase === 'lobby') this.players.splice(index, 1);
    else Object.assign(player, { left: true, connected: false, stack: [], row: [], hand: [], open: [] });
    if (this.hostToken === sessionToken) {
      const humans = this.seated().filter((item) => !item.bot);
      const next = humans.find((item) => item.connected) || humans[0];
      this.hostToken = next ? next.sessionToken : null;
    }
    // A round ends when fewer than two are left in it, or when no person is
    // left in it (computer players alone would play on for nobody).
    if (this.phase === 'countdown' || this.phase === 'playing') {
      const left = this.inRound();
      if (left.length < MIN_PLAYERS || !left.some((item) => !item.bot)) this.finishRound(null);
    }
    return player;
  }

  // Every person dealt in to this round is away. The table holds still until
  // one returns: computer players wait and the stuck-table shuffle waits, so
  // a solo player who locks their phone comes back to the same round.
  everyoneAway() {
    return !this.inRound().some((item) => !item.bot && item.connected);
  }

  // The room closes when no person is left; computer players never keep it open.
  isEmpty() {
    return !this.players.some((item) => !item.left && !item.bot);
  }

  canStart() {
    const seated = this.seated();
    return seated.length >= MIN_PLAYERS && seated.every((item) => item.connected);
  }

  start(requesterId, now) {
    if (!this.isHostId(requesterId)) return { error: 'Only the host can start.' };
    if (this.phase === 'countdown' || this.phase === 'playing') return { error: 'The round is already on.' };
    this.players = this.players.filter((item) => !item.left);
    if (!this.canStart()) return { error: `You need ${MIN_PLAYERS} to ${MAX_PLAYERS} players, all connected.` };
    const rowSize = ROW_SIZE;
    this.players.forEach((player, seat) => {
      const deck = this.shuffleDeck(createDeck(seat));
      Object.assign(player, {
        waiting: false,
        stack: deck.slice(0, STACK_SIZE),
        row: deck.slice(STACK_SIZE, STACK_SIZE + rowSize),
        hand: deck.slice(STACK_SIZE + rowSize),
        open: [],
        played: 0,
        seen: new Map(),
      });
    });
    this.round += 1;
    this.piles = [];
    this.pending = new Map();
    this.lastPlay = null;
    this.result = null;
    this.phase = 'countdown';
    this.countdownEndsAt = now + COUNTDOWN_MS;
    return { countdownMs: COUNTDOWN_MS };
  }

  beginPlay(now) {
    if (this.phase !== 'countdown') return false;
    this.phase = 'playing';
    this.countdownEndsAt = null;
    this.lastPlayAt = now;
    this.players.forEach((player) => { if (player.bot) player.nextBotAt = now + this.botDelay(); });
    return true;
  }

  botDelay() {
    const { min, max } = BOT_DELAY[this.botLevel];
    return min + this.random() * (max - min);
  }

  recordRtt(id, rttMs) {
    const player = this.player(id);
    if (!player || !Number.isFinite(rttMs) || rttMs < 0) return;
    player.rttSamples.push(rttMs);
    if (player.rttSamples.length > RTT_SAMPLES) player.rttSamples.shift();
  }

  // The card at a source: the top of the stack, a row slot, or the open hand card.
  cardAt(player, source) {
    if (source === 'stack') return player.stack[0] || null;
    if (source === 'open') return player.open[player.open.length - 1] || null;
    const match = typeof source === 'string' && source.match(/^row:(\d)$/);
    return match ? player.row[Number(match[1])] || null : null;
  }

  // Deals the next three hand cards face up; the last one is playable. An
  // empty hand first takes back the turned cards with the first one moved to
  // the bottom, so the same press keeps dealing and each pass turns up
  // different cards.
  flip(id) {
    const player = this.player(id);
    if (this.phase !== 'playing' || !player || player.waiting || player.left) return { error: 'not_playing' };
    // Only a hand card that is waiting on a contested pile holds the deal back.
    if (this.pendingFor(player)?.claims.some((claim) => claim.player === player && claim.source === 'open')) return { error: 'pending' };
    if (player.hand.length === 0) {
      if (player.open.length === 0) return { error: 'empty' };
      player.hand = [...player.open.slice(1), player.open[0]];
      player.open = [];
    }
    player.open.push(...player.hand.splice(0, FLIP_COUNT));
    return { ok: true };
  }

  pendingFor(player) {
    for (const contest of this.pending.values()) {
      if (contest.claims.some((claim) => claim.player === player)) return contest;
    }
    return null;
  }

  dropPending(player) {
    for (const [key, contest] of this.pending) {
      contest.claims = contest.claims.filter((claim) => claim.player !== player);
      if (contest.claims.length === 0) this.pending.delete(key);
    }
  }

  // The pile a card can go on: a 1 starts a new pile; any other card goes on
  // the pile of its colour that shows the number below it.
  targetPile(card) {
    if (card.value === 1) return null;
    return this.piles.find((pile) => pile.colour === card.colour && pile.value === card.value - 1) || null;
  }

  // The reaction time a claim is judged on. The phone measures from when it
  // painted the pile's top card to the tap, which leaves network lag out. The
  // server checks it against its own clock: the time since it sent that pile
  // to the phone, minus the slowest recent round trip, minus a little slack.
  checkedReaction(player, pile, reportedMs, now) {
    if (player.bot) return now - pile.changedAt;
    const seen = player.seen.get(pile.id);
    const sentAt = seen && seen.value === pile.value ? seen.at : pile.changedAt;
    const elapsed = Math.max(0, now - sentAt);
    const maxRtt = player.rttSamples.length ? Math.max(...player.rttSamples) : 0;
    const fastestBelievable = Math.max(Math.min(MIN_REACTION_MS, elapsed), elapsed - maxRtt - REACTION_SLACK_MS);
    const reported = Number.isFinite(reportedMs) ? reportedMs : elapsed;
    return Math.min(elapsed, Math.max(fastestBelievable, reported));
  }

  settleWindowMs() {
    const rtts = this.inRound().filter((item) => item.connected && !item.bot).map((item) => (item.rttSamples.length ? median(item.rttSamples) : SETTLE_UNKNOWN_RTT_MS));
    const slowest = rtts.length ? Math.max(...rtts) : SETTLE_MIN_MS;
    return Math.min(SETTLE_MAX_MS, Math.max(SETTLE_MIN_MS, slowest));
  }

  // A play. A 1 starts a pile at once, since nobody can take that from
  // anyone. A card for an existing pile opens a short window for that pile,
  // so a slower connection that tapped first can still win it.
  play(id, { source, reactionMs } = {}, now) {
    const player = this.player(id);
    if (this.phase !== 'playing' || !player || player.waiting || player.left) return { result: 'not_playing' };
    const card = this.cardAt(player, source);
    if (!card) return { result: 'stale' };
    if (this.pendingFor(player)) return { result: 'pending' };
    if (card.value === 1) {
      this.piles.push({ id: this.nextPileId++, colour: card.colour, value: 1, cards: [card], changedAt: now });
      this.takeCard(player, source, card, now);
      return { result: 'played' };
    }
    const pile = this.targetPile(card);
    if (!pile) return { result: 'no_pile' };
    const key = `${pile.id}:${pile.value}`;
    const claim = { player, source, card, reactionMs: this.checkedReaction(player, pile, Number(reactionMs), now), arrivedAt: now };
    const contest = this.pending.get(key);
    if (contest) {
      contest.claims.push(claim);
      return { result: 'accepted' };
    }
    const settleMs = this.settleWindowMs();
    this.pending.set(key, { key, pileId: pile.id, value: pile.value, claims: [claim], settleAt: now + settleMs });
    return { result: 'accepted', settleMs, key };
  }

  // Awards a contested pile to the lowest checked reaction time. Reactions
  // within TIE_MS of the fastest count as a tie, which the earliest arrival
  // wins. Returns the winner and the beaten players, or null.
  settle(key, now) {
    const contest = this.pending.get(key);
    if (!contest) return null;
    this.pending.delete(key);
    if (this.phase !== 'playing') return null;
    const pile = this.piles.find((item) => item.id === contest.pileId);
    // Each claimed card must still be where the player had it.
    const live = contest.claims.filter((claim) => this.cardAt(claim.player, claim.source) === claim.card);
    if (!pile || pile.value !== contest.value || live.length === 0) return { winner: null, beaten: contest.claims.map((claim) => claim.player) };
    const fastest = Math.min(...live.map((claim) => claim.reactionMs));
    const [winning] = live.filter((claim) => claim.reactionMs - fastest < TIE_MS).sort((a, b) => a.arrivedAt - b.arrivedAt);
    pile.value = winning.card.value;
    pile.cards.push(winning.card);
    pile.changedAt = now;
    this.takeCard(winning.player, winning.source, winning.card, now);
    return { winner: winning.player, beaten: contest.claims.filter((claim) => claim !== winning).map((claim) => claim.player) };
  }

  // Moves a played card off its source. An empty row slot takes the top of
  // the stack. A pile that reaches 10 closes. An empty stack ends the round.
  takeCard(player, source, card, now) {
    if (source === 'stack') player.stack.shift();
    else if (source === 'open') player.open.pop();
    else {
      const slot = Number(source.slice(4));
      player.row[slot] = player.stack.length ? player.stack.shift() : null;
    }
    player.played += 1;
    this.lastPlayAt = now;
    const pile = this.piles.find((item) => item.cards.includes(card));
    this.lastPlay = { seq: (this.lastPlay?.seq || 0) + 1, name: player.name, pileId: pile.id, colour: card.colour, value: card.value };
    if (pile.value === 10) this.piles = this.piles.filter((item) => item !== pile);
    if (player.stack.length === 0) this.finishRound(player);
  }

  // Nobody has played for a while: every hand, turned cards included, is shuffled.
  shuffleIfStalled(now) {
    if (this.phase !== 'playing' || this.pending.size) return false;
    // While everyone is away the stall clock does not run.
    if (this.everyoneAway()) this.lastPlayAt = now;
    if (now - this.lastPlayAt < STALL_MS) return false;
    this.inRound().forEach((player) => {
      player.hand = shuffle([...player.open, ...player.hand], this.random);
      player.open = [];
    });
    this.shuffleCount += 1;
    this.lastPlayAt = now;
    return true;
  }

  // A computer player's next move, made through the same rules as a person's.
  // It plays the first card that fits, stack first, then the row, then the
  // open hand card; otherwise it turns over hand cards.
  botMove(bot, now) {
    if (this.phase !== 'playing') return null;
    if (this.everyoneAway()) {
      bot.nextBotAt = Math.max(bot.nextBotAt, now + this.botDelay());
      return null;
    }
    if (now < bot.nextBotAt) return null;
    bot.nextBotAt = now + this.botDelay();
    const sources = ['stack', ...bot.row.map((_, index) => `row:${index}`), 'open'];
    for (const source of sources) {
      const card = this.cardAt(bot, source);
      if (card && (card.value === 1 || this.targetPile(card))) return { type: 'play', outcome: this.play(bot.id, { source }, now) };
    }
    const flipped = this.flip(bot.id);
    return flipped.ok ? { type: 'flip' } : null;
  }

  finishRound(winner) {
    if (this.phase !== 'playing' && this.phase !== 'countdown') return;
    this.pending = new Map();
    const dealt = this.players.filter((item) => !item.waiting);
    dealt.forEach((player) => {
      player.points = player.played - STACK_PENALTY * player.stack.length;
      if (!player.left) player.total += player.points;
    });
    this.result = {
      round: this.round,
      winner: winner ? winner.name : null,
      players: dealt
        .map((player) => ({ name: player.name, bot: player.bot, left: player.left, played: player.played, stackLeft: player.stack.length, points: player.points, total: player.total }))
        .sort((a, b) => b.points - a.points || b.total - a.total),
    };
    this.phase = 'finished';
    this.countdownEndsAt = null;
  }

  summary() {
    const host = this.host();
    return { roomCode: this.roomCode, hostName: host ? host.name : null, phase: this.phase, seats: this.seated().length, maxPlayers: MAX_PLAYERS };
  }

  // State for one player. Sending a pile to a player also starts the
  // server's clock for checking that player's reaction to it.
  stateFor(id, now) {
    const me = this.player(id);
    if (me && this.phase === 'playing') {
      this.piles.forEach((pile) => {
        const seen = me.seen.get(pile.id);
        if (!seen || seen.value !== pile.value) me.seen.set(pile.id, { value: pile.value, at: now });
      });
    }
    const host = this.host();
    const dealt = this.phase === 'playing' || this.phase === 'countdown';
    return {
      roomCode: this.roomCode,
      phase: this.phase,
      round: this.round,
      countdownMs: this.countdownEndsAt ? Math.max(0, Math.ceil(this.countdownEndsAt - now)) : null,
      isHost: Boolean(me && host && me.sessionToken === host.sessionToken),
      hostName: host ? host.name : null,
      canStart: this.canStart(),
      botLevel: this.botLevel,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      piles: this.phase === 'playing' ? this.piles.map((pile) => ({ id: pile.id, colour: pile.colour, value: pile.value })) : [],
      lastPlay: this.lastPlay,
      shuffleCount: this.shuffleCount,
      result: this.phase === 'finished' ? this.result : null,
      you: me ? {
        name: me.name,
        waiting: me.waiting,
        stackTop: dealt && !me.waiting ? publicCard(me.stack[0]) : null,
        stackCount: me.stack.length,
        row: dealt && !me.waiting ? me.row.map(publicCard) : [],
        // The last three turned cards, fanned like solitaire; only the last one plays.
        openFan: dealt && !me.waiting ? me.open.slice(-FLIP_COUNT).map(publicCard) : [],
        openCount: me.open.length,
        handCount: me.hand.length,
      } : null,
      players: this.players.filter((item) => !item.left || this.phase === 'finished').map((item) => ({
        name: item.name,
        bot: item.bot,
        stackCount: item.stack.length,
        connected: item.connected,
        left: item.left,
        waiting: item.waiting,
        isYou: item === me,
        isHost: Boolean(host && item.sessionToken === host.sessionToken),
        reconnectMs: !item.connected && item.removeAt ? Math.max(0, Math.ceil(item.removeAt - now)) : null,
        total: item.total,
      })),
    };
  }
}

module.exports = { TenUpGame, createDeck, shuffle, COLOURS, ROW_SIZE, STACK_SIZE, MIN_PLAYERS, MAX_PLAYERS, COUNTDOWN_MS, STALL_MS, BOT_NAMES };
