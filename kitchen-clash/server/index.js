const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { Server } = require('socket.io');
const { KitchenClashGame, MODES } = require('./game');

const PORT = Number(process.env.PORT || 5200);
const HOST = process.env.HOST || '0.0.0.0';
const ACTIVE_GAME_RECONNECT_MS = Number(process.env.ACTIVE_GAME_RECONNECT_MS || 60_000);
const WAITING_RECONNECT_MS = Number(process.env.WAITING_RECONNECT_MS || 10 * 60_000);
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 2_000);
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const now = () => performance.now();
const app = express();
const server = http.createServer(app);
const io = new Server(server, { path: '/kitchen-clash/socket.io', cors: { origin: true, credentials: true }, pingTimeout: 120_000, pingInterval: 30_000 });
const rooms = new Map();
const roomTimers = new Map();
const idleTimers = new Map();
const removalTimers = new Map();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: true, credentials: true }));
app.get(['/health', '/kitchen-clash/health'], (_request, response) => response.json({ status: 'ok', game: 'kitchen-clash' }));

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

function emitState(room) {
  const time = now();
  room.players.forEach((player) => {
    if (player.connected && !player.left) io.to(player.id).emit('state', room.stateFor(player.id, time));
  });
}

function clearRoomTimer(code) {
  clearTimeout(roomTimers.get(code));
  roomTimers.delete(code);
}

// Restarts the no-match timer whenever a new round opens.
function syncIdleTimer(room) {
  clearTimeout(idleTimers.get(room.roomCode));
  idleTimers.delete(room.roomCode);
  if (room.phase !== 'playing') return;
  idleTimers.set(room.roomCode, setTimeout(() => {
    idleTimers.delete(room.roomCode);
    // A claim being settled opens the next round, which restarts this timer.
    if (!room.refreshRound(now())) return;
    emitState(room);
    syncIdleTimer(room);
  }, Math.max(0, room.roundEndsAt - now())));
}

function deleteRoom(room) {
  clearRoomTimer(room.roomCode);
  clearTimeout(idleTimers.get(room.roomCode));
  idleTimers.delete(room.roomCode);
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
  clearRoomTimer(room.roomCode);
  emitState(room);
  roomTimers.set(room.roomCode, setTimeout(() => {
    roomTimers.delete(room.roomCode);
    if (room.beginPlay(now())) emitState(room);
    syncIdleTimer(room);
  }, countdownMs));
}

function afterDeparture(room) {
  if (room.isEmpty()) return deleteRoom(room);
  if (room.phase === 'finished') clearRoomTimer(room.roomCode);
  // A departure can end a Hot Potato deal, which starts the break before the next one.
  if (room.phase === 'countdown') return startCountdown(room, Math.max(0, room.countdownEndsAt - now()));
  syncIdleTimer(room);
  emitState(room);
}

// Takes this phone out of its room, as an explicit departure. A phone sits
// at one table, so creating, joining or returning to another room does this too.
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
  // App-level round trip measurement, used to check reported reaction times
  // and to size the window that waits for slower claims.
  const pingTimer = setInterval(() => {
    const room = currentRoom(socket);
    if (!room || room.phase === 'lobby') return;
    const sentAt = now();
    socket.timeout(5_000).emit('kc_ping', (error) => {
      if (!error) room.recordRtt(socket.id, now() - sentAt);
    });
  }, PING_INTERVAL_MS);

  // The game is picked before the room exists, so invites already say which one.
  socket.on('create_room', ({ name, mode = 'race' } = {}) => {
    const playerName = cleanName(name);
    if (!playerName) return socket.emit('error_message', 'Please enter a name of up to 16 letters.');
    if (!MODES[mode]) return socket.emit('error_message', 'That game does not exist.');
    leaveCurrentRoom(socket);
    const room = new KitchenClashGame(newRoomCode(), { roundIdleMs: Number(process.env.ROUND_IDLE_MS) || undefined });
    rooms.set(room.roomCode, room);
    const { player } = room.addPlayer(socket.id, playerName);
    room.setMode(socket.id, mode);
    seat(socket, room, player);
  });

  // Lets an invite link say whose game it is and which game, before joining.
  socket.on('room_info', ({ roomCode } = {}, acknowledge) => {
    if (typeof acknowledge !== 'function') return;
    const room = rooms.get(typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '');
    acknowledge(room ? room.summary() : null);
  });

  socket.on('join_room', ({ roomCode, name } = {}) => {
    const code = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
    const room = rooms.get(code);
    const playerName = cleanName(name);
    if (!playerName) return socket.emit('error_message', 'Please enter a name of up to 16 letters.');
    if (!room) return socket.emit('error_message', 'We could not find that room. Check the code and try again.');
    if (room.roomCode !== socket.data.roomCode) leaveCurrentRoom(socket);
    const { player, error } = room.addPlayer(socket.id, playerName);
    if (error) return socket.emit('error_message', error);
    seat(socket, room, player);
  });

  socket.on('reconnect_room', ({ roomCode, sessionToken } = {}) => {
    const room = rooms.get(typeof roomCode === 'string' ? roomCode.toUpperCase() : '');
    const player = room && typeof sessionToken === 'string' ? room.reconnectPlayer(sessionToken, socket.id) : null;
    if (!player) return socket.emit('session_invalid');
    if (socket.data.roomCode && socket.data.roomCode !== room.roomCode) leaveCurrentRoom(socket);
    clearRemoval(room.roomCode, player.sessionToken);
    seat(socket, room, player);
  });

  socket.on('set_mode', (mode) => {
    const room = currentRoom(socket);
    if (!room) return;
    const { error } = room.setMode(socket.id, mode);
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

  socket.on('claim', (payload, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    const room = currentRoom(socket);
    if (!room || typeof payload !== 'object' || payload === null) return reply({ result: 'not_playing' });
    const outcome = room.claim(socket.id, payload, now());
    reply(outcome);
    if (outcome.settleMs !== undefined) {
      clearRoomTimer(room.roomCode);
      roomTimers.set(room.roomCode, setTimeout(() => {
        roomTimers.delete(room.roomCode);
        if (!room.settle(now())) return syncIdleTimer(room);
        // A settled Hot Potato pass can end the deal and start the break.
        if (room.phase === 'countdown') return startCountdown(room, Math.max(0, room.countdownEndsAt - now()));
        emitState(room);
        syncIdleTimer(room);
      }, outcome.settleMs));
    }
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
    // The game carries on without them. Their seat and pile wait for the
    // return window of the phase the table is in when it runs out, so a game
    // that ends meanwhile gives them the results screen's longer wait.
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
app.get('/', (_request, response) => response.redirect(302, '/kitchen-clash/'));
app.get(/^\/kitchen-clash$/, (_request, response) => response.redirect(308, '/kitchen-clash/'));
app.use('/kitchen-clash', express.static(clientDist));
app.get('/kitchen-clash/*', (_request, response) => response.sendFile(path.join(clientDist, 'index.html')));

if (require.main === module) server.listen(PORT, HOST, () => console.log(`Kitchen Clash listening on http://${HOST}:${PORT}`));

module.exports = { app, server, io, rooms };
