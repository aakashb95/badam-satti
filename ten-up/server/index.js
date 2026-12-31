const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { Server } = require('socket.io');
const { TenUpGame } = require('./game');

const PORT = Number(process.env.PORT || 5300);
const HOST = process.env.HOST || '0.0.0.0';
const ACTIVE_GAME_RECONNECT_MS = Number(process.env.ACTIVE_GAME_RECONNECT_MS || 60_000);
const WAITING_RECONNECT_MS = Number(process.env.WAITING_RECONNECT_MS || 10 * 60_000);
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 2_000);
const TICK_MS = 100;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const now = () => performance.now();
const app = express();
const server = http.createServer(app);
const io = new Server(server, { path: '/ten-up/socket.io', cors: { origin: true, credentials: true }, pingTimeout: 120_000, pingInterval: 30_000 });
const rooms = new Map();
const countdownTimers = new Map();
const settleTimers = new Map();
const removalTimers = new Map();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: true, credentials: true }));
app.get(['/health', '/ten-up/health'], (_request, response) => response.json({ status: 'ok', game: 'ten-up' }));

function newRoomCode() {
  let code;
  do code = Array.from({ length: 6 }, () => ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)]).join('');
  while (rooms.has(code));
  return code;
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 16 && !/[\u0000-\u001F\u007F]/.test(name) ? name : null;
}

const normaliseCode = (value) => (typeof value === 'string' ? value.trim().toUpperCase() : '');

function emitState(room) {
  const time = now();
  room.players.forEach((player) => {
    if (!player.bot && player.connected && !player.left) io.to(player.id).emit('state', room.stateFor(player.id, time));
  });
}

function clearSettleTimers(code) {
  for (const [key, timer] of settleTimers) {
    if (key.startsWith(`${code}|`)) {
      clearTimeout(timer);
      settleTimers.delete(key);
    }
  }
}

function deleteRoom(room) {
  clearTimeout(countdownTimers.get(room.roomCode));
  countdownTimers.delete(room.roomCode);
  clearSettleTimers(room.roomCode);
  room.players.forEach((player) => clearRemoval(room.roomCode, player.sessionToken));
  rooms.delete(room.roomCode);
}

const removalKey = (code, token) => `${code}:${token}`;
function clearRemoval(code, token) {
  const key = removalKey(code, token);
  clearTimeout(removalTimers.get(key));
  removalTimers.delete(key);
}

function startCountdown(room, countdownMs) {
  clearTimeout(countdownTimers.get(room.roomCode));
  emitState(room);
  countdownTimers.set(room.roomCode, setTimeout(() => {
    countdownTimers.delete(room.roomCode);
    if (room.beginPlay(now())) emitState(room);
  }, countdownMs));
}

// A contested pile is settled after its window; the beaten players hear so.
function scheduleSettle(room, outcome) {
  if (outcome.settleMs === undefined) return;
  const timerKey = `${room.roomCode}|${outcome.key}`;
  settleTimers.set(timerKey, setTimeout(() => {
    settleTimers.delete(timerKey);
    const settled = room.settle(outcome.key, now());
    if (!settled) return;
    settled.beaten.forEach((player) => {
      if (!player.bot && player.connected) io.to(player.id).emit('beaten', { by: settled.winner ? settled.winner.name : null });
    });
    emitState(room);
  }, outcome.settleMs));
}

function afterPlay(room, outcome) {
  scheduleSettle(room, outcome);
  if (outcome.result === 'played' || room.phase === 'finished') {
    if (room.phase === 'finished') clearSettleTimers(room.roomCode);
    emitState(room);
  }
}

function afterDeparture(room) {
  if (room.isEmpty()) return deleteRoom(room);
  if (room.phase === 'finished') {
    clearTimeout(countdownTimers.get(room.roomCode));
    clearSettleTimers(room.roomCode);
  }
  emitState(room);
}

// One clock for every room: computer players move, and a stalled table
// gets its hands shuffled.
setInterval(() => {
  const time = now();
  rooms.forEach((room) => {
    if (room.phase !== 'playing') return;
    let changed = room.shuffleIfStalled(time);
    room.players.forEach((player) => {
      if (!player.bot || player.left || room.phase !== 'playing') return;
      const move = room.botMove(player, time);
      if (!move) return;
      if (move.type === 'flip') changed = true;
      else afterPlay(room, move.outcome);
    });
    if (changed) emitState(room);
  });
}, TICK_MS).unref();

// Takes this phone out of its room, as an explicit departure.
function leaveCurrentRoom(socket) {
  const room = currentRoom(socket);
  const token = socket.data.sessionToken;
  socket.data.roomCode = null;
  if (!room) return;
  socket.leave(room.roomCode);
  clearRemoval(room.roomCode, token);
  if (room.removePlayer(token)) afterDeparture(room);
}

function currentRoom(socket) {
  return socket.data.roomCode ? rooms.get(socket.data.roomCode) : null;
}

function seat(socket, room, player) {
  socket.join(room.roomCode);
  socket.data.roomCode = room.roomCode;
  socket.data.sessionToken = player.sessionToken;
  socket.emit('session', { roomCode: room.roomCode, sessionToken: player.sessionToken, name: player.name });
  emitState(room);
}

io.on('connection', (socket) => {
  // App-level round trips, used to check reported reaction times and to
  // size the window that waits for slower plays on the same pile.
  const pingTimer = setInterval(() => {
    const room = currentRoom(socket);
    if (!room || room.phase === 'lobby') return;
    const sentAt = now();
    socket.timeout(5_000).emit('tu_ping', (error) => {
      if (!error) room.recordRtt(socket.id, now() - sentAt);
    });
  }, PING_INTERVAL_MS);

  // Play alone: the room fills with computer players and starts at once.
  socket.on('create_room', ({ name, bots = 0, level } = {}) => {
    const playerName = cleanName(name);
    if (!playerName) return socket.emit('error_message', 'Please enter a name of up to 16 letters.');
    // A phone sits at one table: starting a new one leaves the old one.
    leaveCurrentRoom(socket);
    const botCount = Number.isInteger(bots) ? Math.min(3, Math.max(0, bots)) : 0;
    const room = new TenUpGame(newRoomCode(), { botLevel: level });
    rooms.set(room.roomCode, room);
    const { player } = room.addPlayer(socket.id, playerName);
    for (let index = 0; index < botCount; index += 1) room.addBot(socket.id);
    seat(socket, room, player);
    if (botCount > 0) {
      const { countdownMs } = room.start(socket.id, now());
      startCountdown(room, countdownMs);
    }
  });

  socket.on('room_info', ({ roomCode } = {}, acknowledge) => {
    if (typeof acknowledge !== 'function') return;
    const room = rooms.get(normaliseCode(roomCode));
    acknowledge(room ? room.summary() : null);
  });

  socket.on('join_room', ({ roomCode, name } = {}) => {
    const room = rooms.get(normaliseCode(roomCode));
    const playerName = cleanName(name);
    if (!playerName) return socket.emit('error_message', 'Please enter a name of up to 16 letters.');
    if (!room) return socket.emit('error_message', 'No room with that code.');
    if (room.roomCode !== socket.data.roomCode) leaveCurrentRoom(socket);
    const { player, error } = room.addPlayer(socket.id, playerName);
    if (error) return socket.emit('error_message', error);
    seat(socket, room, player);
  });

  socket.on('reconnect_room', ({ roomCode, sessionToken } = {}) => {
    const room = rooms.get(normaliseCode(roomCode));
    const player = room && typeof sessionToken === 'string' ? room.reconnectPlayer(sessionToken, socket.id) : null;
    if (!player) return socket.emit('session_invalid');
    if (socket.data.roomCode && socket.data.roomCode !== room.roomCode) leaveCurrentRoom(socket);
    clearRemoval(room.roomCode, player.sessionToken);
    seat(socket, room, player);
  });

  socket.on('add_bot', () => {
    const room = currentRoom(socket);
    if (!room) return;
    const { error } = room.addBot(socket.id);
    if (error) return socket.emit('error_message', error);
    emitState(room);
  });

  socket.on('set_bot_level', (level) => {
    const room = currentRoom(socket);
    if (!room) return;
    const { error } = room.setBotLevel(socket.id, level);
    if (error) return socket.emit('error_message', error);
    emitState(room);
  });

  socket.on('remove_bot', (name) => {
    const room = currentRoom(socket);
    if (!room) return;
    const { error } = room.removeBot(socket.id, name);
    if (error) return socket.emit('error_message', error);
    emitState(room);
  });

  socket.on('start_game', () => {
    const room = currentRoom(socket);
    if (!room) return;
    const { error, countdownMs } = room.start(socket.id, now());
    if (error) return socket.emit('error_message', error);
    startCountdown(room, countdownMs);
  });

  socket.on('play', (payload, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    const room = currentRoom(socket);
    if (!room || typeof payload !== 'object' || payload === null) return reply({ result: 'not_playing' });
    const outcome = room.play(socket.id, payload, now());
    reply({ result: outcome.result });
    afterPlay(room, outcome);
  });

  socket.on('flip', (acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    const room = currentRoom(socket);
    if (!room) return reply({ error: 'not_playing' });
    const outcome = room.flip(socket.id);
    reply(outcome);
    if (outcome.ok) emitState(room);
  });

  socket.on('leave_room', (acknowledge) => {
    leaveCurrentRoom(socket);
    if (typeof acknowledge === 'function') acknowledge({ ok: true });
  });

  socket.on('disconnect', () => {
    clearInterval(pingTimer);
    const room = currentRoom(socket);
    const token = socket.data.sessionToken;
    if (!room) return;
    const disconnectedAt = now();
    const graceFor = () => (room.phase === 'countdown' || room.phase === 'playing' ? ACTIVE_GAME_RECONNECT_MS : WAITING_RECONNECT_MS);
    const player = room.disconnectPlayer(socket.id, disconnectedAt, graceFor());
    if (!player) return;
    // The table carries on. The seat and cards wait for the return window,
    // which is the window of the phase the table is in when it runs out: a
    // round that ends meanwhile gives the results screen's longer wait.
    emitState(room);
    clearRemoval(room.roomCode, token);
    const key = removalKey(room.roomCode, token);
    const expire = () => {
      removalTimers.delete(key);
      const seated = room.players.find((item) => item.sessionToken === token);
      if (!rooms.has(room.roomCode) || !seated || seated.left || seated.connected) return;
      const remaining = disconnectedAt + graceFor() - now();
      if (remaining > 0) {
        seated.removeAt = disconnectedAt + graceFor();
        emitState(room);
        removalTimers.set(key, setTimeout(expire, remaining));
        return;
      }
      if (room.removePlayer(token)) afterDeparture(room);
    };
    removalTimers.set(key, setTimeout(expire, graceFor()));
  });
});

const clientDist = path.join(__dirname, '../client/dist');
app.get('/', (_request, response) => response.redirect(302, '/ten-up/'));
app.get(/^\/ten-up$/, (_request, response) => response.redirect(308, '/ten-up/'));
app.use('/ten-up', express.static(clientDist));
app.get('/ten-up/*', (_request, response) => response.sendFile(path.join(clientDist, 'index.html')));

if (require.main === module) server.listen(PORT, HOST, () => console.log(`Ten Up listening on http://${HOST}:${PORT}`));

module.exports = { app, server, io, rooms };
