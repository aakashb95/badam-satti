const test = require('node:test');
const assert = require('node:assert/strict');
const { TenUpGame, createDeck } = require('../game');

// A deck in a chosen order: the listed cards first (as "red-3"), then the
// rest of the 40 in their usual order. The first 10 form the stack, the next
// ones the row, the rest the hand.
function arranged(first = []) {
  return (deck) => {
    const owner = deck[0].owner;
    const picked = first.map((name) => deck.find((card) => card.id === `${owner}-${name}`));
    return [...picked, ...deck.filter((card) => !picked.includes(card))];
  };
}

// Deals with each seat's cards in the given order and starts play at t = 0.
function playingGame(names, orders = {}, options = {}) {
  const game = new TenUpGame('TEST01', {
    shuffleDeck: (deck) => arranged(orders[names[deck[0].owner]] || [])(deck),
    random: () => 0.5,
    ...options,
  });
  names.forEach((name) => game.addPlayer(name, name, { sessionToken: name }));
  assert.equal(game.start(names[0], 0).countdownMs, 3000);
  game.beginPlay(0);
  return game;
}

test('each player gets their own 40 cards: 10 in the stack, 3 open in the row, the rest in hand', () => {
  assert.equal(createDeck(0).length, 40);
  for (const [count, row] of [[2, 3], [3, 3], [4, 3]]) {
    const names = ['A', 'B', 'C', 'D'].slice(0, count);
    const game = playingGame(names);
    names.forEach((name) => {
      const player = game.player(name);
      assert.equal(player.stack.length, 10);
      assert.equal(player.row.length, row);
      assert.equal(player.hand.length, 40 - 10 - row);
      assert.ok([...player.stack, ...player.row, ...player.hand].every((card) => card.owner === game.players.indexOf(player)));
    });
  }
  const full = new TenUpGame('FULL01');
  ['A', 'B', 'C', 'D'].forEach((name) => full.addPlayer(name, name));
  assert.match(full.addPlayer('E', 'E').error, /full/);
});

test('a 1 starts a pile, the next number of the same colour goes on it, other cards do not', () => {
  const game = playingGame(['A', 'B'], { A: ['red-1', 'blue-2', 'red-2'] });
  assert.equal(game.play('A', { source: 'stack' }, 100).result, 'played');
  assert.deepEqual(game.piles.map(({ colour, value }) => ({ colour, value })), [{ colour: 'red', value: 1 }]);
  // The stack now shows blue 2, which has no blue pile to go on.
  assert.equal(game.play('A', { source: 'stack' }, 200).result, 'no_pile');
  game.player('A').stack.shift();
  const outcome = game.play('A', { source: 'stack' }, 300);
  assert.equal(outcome.result, 'accepted');
  game.settle(outcome.key, 300 + outcome.settleMs);
  assert.equal(game.piles[0].value, 2);
});

test('a row card that is played is replaced by the top of the stack', () => {
  const game = playingGame(['A', 'B'], { A: ['blue-9', 'red-8', 'red-7', 'red-6', 'red-5', 'red-4', 'red-3', 'red-2', 'gold-9', 'gold-8', 'green-1'] });
  assert.equal(game.player('A').row[0].id, '0-green-1');
  assert.equal(game.play('A', { source: 'row:0' }, 50).result, 'played');
  assert.equal(game.player('A').row[0].id, '0-blue-9');
  assert.equal(game.player('A').stack.length, 9);
});

test('the hand deals three at a time, the last one playable, and keeps dealing with different cards on each pass', () => {
  const game = playingGame(['A', 'B']);
  const player = game.player('A');
  const handSize = player.hand.length;
  const order = [...player.hand];
  const third = player.hand[2];
  assert.ok(game.flip('A').ok);
  assert.equal(game.cardAt(player, 'open'), third);
  while (player.hand.length) game.flip('A');
  assert.equal(player.open.length, handSize);
  // The next deal takes the turned cards back and deals again at once. The
  // first card went to the bottom, so the fourth card now shows third.
  assert.ok(game.flip('A').ok);
  assert.equal(player.hand.length, handSize - 3);
  assert.equal(player.open.length, 3);
  assert.equal(game.cardAt(player, 'open'), order[3]);
});

test('a card waiting on a contested pile holds the deal back only when it is the hand card', () => {
  const game = playingGame(['A', 'B'], { A: ['red-2'], B: ['red-1'] });
  game.play('B', { source: 'stack' }, 100);
  const fromStack = game.play('A', { source: 'stack' }, 200);
  assert.equal(fromStack.result, 'accepted');
  assert.ok(game.flip('A').ok, 'dealing is not blocked by a stack card in flight');
  game.settle(fromStack.key, 200 + fromStack.settleMs);
  assert.equal(game.piles[0].value, 2);
  // Put red 3 on top of the turned cards and send it.
  const player = game.player('A');
  const three = [...player.hand, ...player.open, ...player.stack, ...player.row].find((card) => card.id === '0-red-3');
  for (const list of [player.hand, player.stack]) { const at = list.indexOf(three); if (at >= 0) list.splice(at, 1); }
  player.open = player.open.filter((card) => card !== three);
  player.row = player.row.map((card) => (card === three ? null : card));
  player.open.push(three);
  const fromHand = game.play('A', { source: 'open' }, 1000);
  assert.equal(fromHand.result, 'accepted');
  assert.equal(game.flip('A').error, 'pending');
  game.settle(fromHand.key, 1000 + fromHand.settleMs);
  assert.equal(game.piles[0].value, 3);
  assert.ok(game.flip('A').ok);
});

test('the faster tap wins a contested pile even when it reaches the server later over a slow link', () => {
  const game = playingGame(['Wifi', 'Mobile'], { Wifi: ['red-1', 'red-2'], Mobile: ['red-2'] });
  game.recordRtt('Wifi', 40);
  game.recordRtt('Mobile', 300);
  game.play('Wifi', { source: 'stack' }, 1000);
  game.stateFor('Wifi', 1000);
  game.stateFor('Mobile', 1000);
  // Wifi taps 1200 ms after seeing the pile and arrives at 1000 + 20 + 1200 + 20.
  const first = game.play('Wifi', { source: 'stack', reactionMs: 1200 }, 2240);
  assert.equal(first.result, 'accepted');
  assert.equal(first.settleMs, 300);
  // Mobile taps after 1000 ms and arrives at 1000 + 150 + 1000 + 150.
  assert.equal(game.play('Mobile', { source: 'stack', reactionMs: 1000 }, 2300).result, 'accepted');
  const settled = game.settle(first.key, 2540);
  assert.equal(settled.winner.name, 'Mobile');
  assert.deepEqual(settled.beaten.map((player) => player.name), ['Wifi']);
  assert.equal(game.piles[0].value, 2);
  // The beaten card stays where it was.
  assert.equal(game.player('Wifi').stack[0].id, '0-red-2');
  assert.equal(game.player('Mobile').stack.length, 9);
});

test('a phone that reports an impossibly fast tap is judged on the server clock', () => {
  const game = playingGame(['Honest', 'Cheater'], { Honest: ['red-1', 'red-2'], Cheater: ['red-2'] });
  game.recordRtt('Honest', 400);
  game.recordRtt('Cheater', 300);
  game.play('Honest', { source: 'stack' }, 1000);
  game.stateFor('Honest', 1000);
  game.stateFor('Cheater', 1000);
  // Cheater arrives 1290 ms after the pile was sent and claims 100 ms; the
  // server's floor for it is 1290 - 300 - 50 = 940 ms.
  const first = game.play('Cheater', { source: 'stack', reactionMs: 100 }, 2290);
  game.play('Honest', { source: 'stack', reactionMs: 900 }, 2300);
  assert.equal(game.settle(first.key, 2600).winner.name, 'Honest');
});

test('a pile that reaches 10 closes, and emptying the stack ends the round with points', () => {
  const reds = Array.from({ length: 10 }, (_, index) => `red-${index + 1}`);
  const game = playingGame(['A', 'B'], { A: reds });
  for (let value = 1; value <= 10; value += 1) {
    const outcome = game.play('A', { source: 'stack' }, value * 1000);
    if (outcome.key) game.settle(outcome.key, value * 1000 + outcome.settleMs);
  }
  assert.equal(game.piles.length, 0);
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winner, 'A');
  const [first, second] = game.result.players;
  assert.deepEqual([first.name, first.points, first.total], ['A', 10, 10]);
  // B played nothing and has 10 cards left in the stack: 0 - 2 × 10.
  assert.deepEqual([second.name, second.points, second.stackLeft], ['B', -20, 10]);
});

test('computer players play through the same rules and fill seats up to four', () => {
  const game = new TenUpGame('BOTS01', { shuffleDeck: arranged(['green-1']), random: () => 0 });
  game.addPlayer('me', 'Me', { sessionToken: 'me' });
  ['Robo', 'Bolt', 'Chip'].forEach((name) => assert.equal(game.addBot('me').player.name, name));
  assert.match(game.addBot('me').error, /No more|full/);
  game.start('me', 0);
  game.beginPlay(0);
  const robo = game.players[1];
  assert.equal(game.botMove(robo, 100), null, 'a bot waits before its first move');
  assert.equal(game.botMove(robo, 700).outcome.result, 'played');
  assert.equal(game.piles.length, 1);
  assert.equal(robo.stack.length, 9);
});

test('hard computer players move faster than easy ones, and only the host changes the level between rounds', () => {
  const firstMoveAt = (level) => {
    const game = new TenUpGame('LEVEL1', { botLevel: level, random: () => 0.5 });
    game.addPlayer('me', 'Me', { sessionToken: 'me' });
    game.addBot('me');
    game.start('me', 0);
    game.beginPlay(0);
    return game.players[1].nextBotAt;
  };
  assert.equal(firstMoveAt('hard'), 850);
  assert.equal(firstMoveAt('easy'), 1900);
  const game = new TenUpGame('LEVEL2');
  game.addPlayer('a', 'Asha', { sessionToken: 'a' });
  game.addPlayer('b', 'Bilal', { sessionToken: 'b' });
  assert.equal(game.botLevel, 'hard');
  assert.match(game.setBotLevel('b', 'easy').error, /host/);
  assert.ok(game.setBotLevel('a', 'easy').ok);
  assert.equal(game.stateFor('b', 0).botLevel, 'easy');
  game.start('a', 0);
  assert.match(game.setBotLevel('a', 'hard').error, /between rounds/);
});

test('a room with only computer players left closes, and a leaving person hands the host on', () => {
  const game = new TenUpGame('HOST01');
  game.addPlayer('a', 'Asha', { sessionToken: 'a' });
  game.addPlayer('b', 'Bilal', { sessionToken: 'b' });
  game.addBot('a');
  game.removePlayer('a');
  assert.equal(game.host().name, 'Bilal');
  assert.equal(game.isEmpty(), false);
  game.removePlayer('b');
  assert.equal(game.isEmpty(), true);
});

test('a dropped player keeps their seat and cards, and returns with the same cards', () => {
  const game = playingGame(['A', 'B', 'C']);
  const cards = game.player('B').stack.map((card) => card.id);
  game.disconnectPlayer('B', 1000, 60_000);
  assert.equal(game.player('B').connected, false);
  assert.equal(game.phase, 'playing');
  const back = game.reconnectPlayer('B', 'B2');
  assert.deepEqual(back.stack.map((card) => card.id), cards);
  assert.equal(game.stateFor('B2', 2000).you.stackCount, 10);
});

test('the round ends when a departure leaves one player', () => {
  const game = playingGame(['A', 'B']);
  game.removePlayer('B');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winner, null);
});

test('someone who joins mid-round waits and is dealt in to the next round', () => {
  const game = playingGame(['A', 'B']);
  const { player } = game.addPlayer('C', 'C', { sessionToken: 'C' });
  assert.equal(player.waiting, true);
  assert.deepEqual(game.stateFor('C', 0).you.row, []);
  game.removePlayer('B');
  game.addBot('A');
  game.start('A', 10);
  assert.equal(game.player('C').waiting, false);
  assert.equal(game.player('C').row.length, 3);
});

test('a table where nobody plays for 10 seconds gets its hands shuffled', () => {
  const game = playingGame(['A', 'B']);
  game.flip('A');
  assert.equal(game.shuffleIfStalled(9_000), false);
  assert.equal(game.shuffleIfStalled(10_000), true);
  assert.equal(game.player('A').open.length, 0);
  assert.equal(game.player('A').hand.length, 27);
});

test('while every person in the round is away, computer players and the stuck-table shuffle wait', () => {
  const game = new TenUpGame('AWAY01', { random: () => 0 });
  game.addPlayer('me', 'Me', { sessionToken: 'me' });
  game.addBot('me');
  game.start('me', 0);
  game.beginPlay(0);
  const bot = game.players[1];
  game.disconnectPlayer('me', 100, 60_000);
  for (let t = 1_000; t <= 50_000; t += 1_000) {
    assert.equal(game.botMove(bot, t), null);
    assert.equal(game.shuffleIfStalled(t), false);
  }
  assert.equal(bot.stack.length + bot.row.filter(Boolean).length, 13, 'the computer player played nothing');
  game.reconnectPlayer('me', 'me2');
  assert.equal(game.shuffleIfStalled(51_000), false, 'the stall clock starts again on return');
  assert.notEqual(game.botMove(bot, 52_000), null, 'the computer player moves again once someone is back');
});

test('a round ends when the last person in it leaves, even with a person waiting for the next round', () => {
  const game = new TenUpGame('LAST01');
  game.addPlayer('a', 'Asha', { sessionToken: 'a' });
  game.addBot('a');
  game.addBot('a');
  game.start('a', 0);
  game.beginPlay(0);
  game.addPlayer('b', 'Bilal', { sessionToken: 'b' });
  game.removePlayer('a');
  assert.equal(game.phase, 'finished');
  assert.equal(game.host().name, 'Bilal');
  assert.equal(game.isEmpty(), false);
  assert.ok(game.start('b', 10).countdownMs, 'the waiting person can start the next round with the computer players');
  assert.equal(game.player('b').waiting, false);
});
