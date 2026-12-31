import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import Table from './Table';
import { isSoundOn, playBeaten, playMine, playOther, playRoundEnd, setSoundOn, unlockAudio } from './sounds';
import type { BotLevel, GameState, RoomSummary, Source } from './types';

const SESSION_KEY = 'ten-up-session';
const NAME_KEY = 'ten-up-name';
const LEVEL_KEY = 'ten-up-computer-level';
const LEVELS: Array<[BotLevel, string]> = [['easy', 'Easy'], ['hard', 'Hard']];

// Easy or Hard computer players, as two buttons; the chosen one is filled.
function LevelPicker({ level, onPick }: { level: BotLevel; onPick: (level: BotLevel) => void }) {
  return (
    <div className="levels" role="group" aria-label="Computer players">
      {LEVELS.map(([value, label]) => <button key={value} type="button" aria-pressed={level === value} onClick={() => onPick(value)}>{label}</button>)}
    </div>
  );
}
const BASE = '/ten-up/';

type Screen = 'home' | 'alone' | 'friends' | 'join';

function inviteCode() {
  return window.location.pathname.match(/\/ten-up\/r\/([a-z0-9]{6})\/?$/i)?.[1]?.toUpperCase() || '';
}

function readSession(): { roomCode: string; sessionToken: string } | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

function useTick(active: boolean, intervalMs: number) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setTick((value) => value + 1), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
}

function HowTo() {
  return (
    <ol className="how-to">
      <li>Everyone plays at once.</li>
      <li>A 1 starts a pile. Each pile takes the next number of its colour, up to 10.</li>
      <li>Tap a card to play it. Tap your hand to turn over 3 cards.</li>
      <li>Empty your stack to end the round. +1 for each card you played, −2 for each card left in your stack.</li>
    </ol>
  );
}

export default function App() {
  const socketRef = useRef<Socket | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const receivedAtRef = useRef(0);
  const [state, setState] = useState<GameState | null>(null);
  const [connected, setConnected] = useState(false);
  const [hasSession, setHasSession] = useState(() => Boolean(readSession()));
  const [screen, setScreen] = useState<Screen>(() => (inviteCode() ? 'join' : 'home'));
  const [name, setName] = useState(() => window.localStorage.getItem(NAME_KEY) || '');
  const [code, setCode] = useState(inviteCode);
  const [roomInfo, setRoomInfo] = useState<RoomSummary | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [soundOn, setSoundOnState] = useState(isSoundOn);
  const [copied, setCopied] = useState(false);
  const [beatenAt, setBeatenAt] = useState(0);
  const [level, setLevel] = useState<BotLevel>(() => (window.localStorage.getItem(LEVEL_KEY) === 'easy' ? 'easy' : 'hard'));
  const [toast, setToast] = useState('');

  const resetToHome = useCallback((message = '') => {
    window.sessionStorage.removeItem(SESSION_KEY);
    setHasSession(false);
    stateRef.current = null;
    setState(null);
    setScreen('home');
    setCode('');
    setError(message);
    window.history.replaceState({ tu: 'home' }, '', BASE);
  }, []);

  useEffect(() => {
    const socket = io({ path: '/ten-up/socket.io', reconnectionDelay: 800, reconnectionDelayMax: 4_000 });
    socketRef.current = socket;
    socket.on('connect', () => {
      setConnected(true);
      const session = readSession();
      if (session) socket.emit('reconnect_room', session);
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('tu_ping', (acknowledge: () => void) => acknowledge());
    socket.on('session', (session: { roomCode: string; sessionToken: string }) => {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      setHasSession(true);
      setError('');
      const url = `${BASE}r/${session.roomCode}`;
      if (window.history.state?.tu === 'room') window.history.replaceState({ tu: 'room' }, '', url);
      else window.history.pushState({ tu: 'room' }, '', url);
    });
    socket.on('session_invalid', () => resetToHome('That game has ended.'));
    socket.on('error_message', (text: string) => setError(text));
    socket.on('beaten', () => {
      setBeatenAt(performance.now());
      playBeaten();
    });
    socket.on('state', (next: GameState) => {
      const previous = stateRef.current;
      receivedAtRef.current = performance.now();
      if (next.lastPlay && next.lastPlay.seq !== previous?.lastPlay?.seq && next.phase === 'playing') {
        if (next.lastPlay.name === next.you?.name) playMine(); else playOther();
      }
      if (previous && next.shuffleCount !== previous.shuffleCount) setToast('Stuck. Hands shuffled.');
      if (next.phase === 'finished' && previous?.phase === 'playing') playRoundEnd();
      stateRef.current = next;
      setState(next);
    });
    return () => { socket.disconnect(); };
  }, [resetToHome]);

  // Each screen is a history entry, so the phone's Back steps back. In a room, Back asks first.
  useEffect(() => {
    window.history.replaceState({ tu: inviteCode() ? 'join' : 'home' }, '');
    const onPop = (event: PopStateEvent) => {
      if (stateRef.current) {
        window.history.pushState({ tu: 'room' }, '', `${BASE}r/${stateRef.current.roomCode}`);
        setConfirmLeave(true);
        return;
      }
      setError('');
      const target = event.state?.tu;
      setScreen(['alone', 'friends', 'join'].includes(target) ? target : 'home');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const unlock = () => unlockAudio();
    const events = ['pointerdown', 'touchend', 'keydown'];
    events.forEach((type) => window.addEventListener(type, unlock, { passive: true }));
    return () => events.forEach((type) => window.removeEventListener(type, unlock));
  }, []);

  useEffect(() => {
    if (screen !== 'join' || code.length !== 6 || !connected) return setRoomInfo(undefined);
    let current = true;
    socketRef.current?.timeout(5_000).emit('room_info', { roomCode: code }, (timeout: Error | null, info: RoomSummary | null) => {
      if (current) setRoomInfo(timeout ? undefined : info);
    });
    return () => { current = false; };
  }, [screen, code, connected]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(''), 2_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const anyoneAway = Boolean(state?.players.some((player) => player.reconnectMs !== null));
  useTick(state?.phase === 'countdown' || anyoneAway, 250);
  // Countdowns run on from the last state the server sent.
  const elapsed = performance.now() - receivedAtRef.current;
  const shown = state && state.countdownMs !== null ? { ...state, countdownMs: Math.max(0, state.countdownMs - elapsed) } : state;

  const go = (next: Screen) => {
    setError('');
    window.history.pushState({ tu: next }, '', window.location.pathname);
    setScreen(next);
  };
  const back = () => {
    setError('');
    if (window.history.state?.tu !== 'home' && window.history.length > 1 && !inviteCode()) return window.history.back();
    window.history.replaceState({ tu: 'home' }, '', BASE);
    setCode('');
    setScreen('home');
  };

  const send = (event: FormEvent, bots = 0) => {
    event.preventDefault();
    const trimmed = name.trim() || (screen === 'alone' ? 'You' : '');
    if (screen === 'join' && code.length !== 6) return setError('Type the 6-letter code.');
    if (!trimmed) return setError('Type your name.');
    if (name.trim()) window.localStorage.setItem(NAME_KEY, trimmed);
    setError('');
    if (screen === 'join') socketRef.current?.emit('join_room', { roomCode: code, name: trimmed });
    else socketRef.current?.emit('create_room', { name: trimmed, bots, level });
  };

  const play = (source: Source, reactionMs: number | undefined) => new Promise<string>((resolve) => {
    const socket = socketRef.current;
    // A tap made while offline is dropped, never queued.
    if (!socket?.connected) return resolve('offline');
    socket.timeout(5_000).emit('play', { source, reactionMs }, (timeout: Error | null, reply: { result: string }) => resolve(timeout ? 'timeout' : reply.result));
  });
  const flip = () => { if (socketRef.current?.connected) socketRef.current.emit('flip'); };

  const leave = () => {
    setConfirmLeave(false);
    setMenuOpen(false);
    const socket = socketRef.current;
    if (socket?.connected) socket.timeout(2_000).emit('leave_room', () => resetToHome());
    else resetToHome();
  };

  const invite = async () => {
    if (!state) return;
    const url = `${window.location.origin}${BASE}r/${state.roomCode}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Ten Up', text: `Play Ten Up with me. Code ${state.roomCode}`, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2_000);
      }
    } catch { /* The share sheet was closed. */ }
  };

  const toggleSound = () => {
    setSoundOn(!soundOn);
    setSoundOnState(!soundOn);
    if (!soundOn) {
      unlockAudio();
      playMine();
    }
  };

  const menuButton = <button type="button" className="icon-button" onClick={() => setMenuOpen(true)} aria-label="Menu">☰</button>;
  const overlays = (
    <>
      {menuOpen && (
        <div className="backdrop" role="presentation" onClick={() => setMenuOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Menu" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="sheet-item" role="switch" aria-checked={soundOn} onClick={toggleSound}>Sound<span>{soundOn ? 'On' : 'Off'}</span></button>
            <button type="button" className="sheet-item" onClick={() => { setMenuOpen(false); setHelpOpen(true); }}>How to play</button>
            {state && <button type="button" className="sheet-item danger" onClick={() => { setMenuOpen(false); setConfirmLeave(true); }}>Leave</button>}
            <button type="button" className="sheet-item muted" autoFocus onClick={() => setMenuOpen(false)}>Close</button>
          </div>
        </div>
      )}
      {helpOpen && (
        <div className="backdrop" role="presentation" onClick={() => setHelpOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="help-title">How to play</h2>
            <HowTo />
            <button type="button" className="primary" autoFocus onClick={() => setHelpOpen(false)}>OK</button>
          </div>
        </div>
      )}
      {confirmLeave && (
        <div className="backdrop" role="presentation" onClick={() => setConfirmLeave(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="leave-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="leave-title">Leave the game?</h2>
            <div className="pair">
              <button type="button" className="secondary" autoFocus onClick={() => setConfirmLeave(false)}>Stay</button>
              <button type="button" className="primary danger" onClick={leave}>Leave</button>
            </div>
          </div>
        </div>
      )}
      {hasSession && !connected && <p className="banner" role="status">Reconnecting…</p>}
      {toast && <p className="banner" role="status">{toast}</p>}
    </>
  );

  if (shown && shown.you && !shown.you.waiting && (shown.phase === 'playing' || shown.phase === 'countdown')) {
    return <><Table state={shown} menu={menuButton} onPlay={play} onFlip={flip} beatenAt={beatenAt} />{overlays}</>;
  }

  if (shown) {
    const seated = shown.players.filter((player) => !player.left);
    const canAddBot = shown.isHost && seated.length < shown.maxPlayers;
    const seats = (
      <ul className="seats">
        {seated.map((player) => (
          <li key={player.name} className={player.connected ? '' : 'away'}>
            <span>{player.name}{player.isYou ? ' (you)' : ''}</span>
            {shown.isHost && player.bot
              ? <button type="button" className="text-button" aria-label={`Remove ${player.name}`} onClick={() => socketRef.current?.emit('remove_bot', player.name)}>✕</button>
              : <small>{player.bot ? 'computer' : player.reconnectMs !== null ? `${Math.ceil(player.reconnectMs / 1000)} s` : player.isHost ? 'host' : ''}</small>}
          </li>
        ))}
        {shown.isHost && seated.some((player) => player.bot) && <li className="level-row"><LevelPicker level={shown.botLevel} onPick={(next) => socketRef.current?.emit('set_bot_level', next)} /></li>}
        {canAddBot && <li><button type="button" className="text-button add" onClick={() => socketRef.current?.emit('add_bot')}>+ Computer</button></li>}
      </ul>
    );
    const action = shown.isHost
      ? <button type="button" className="primary" disabled={!shown.canStart} onClick={() => socketRef.current?.emit('start_game')}>{shown.phase === 'finished' ? 'Next round' : 'Start'}</button>
      : <p className="quiet">{shown.hostName} starts</p>;

    if (shown.phase === 'finished' && shown.result) {
      const result = shown.result;
      return (
        <main className="screen">
          <header className="bar">{menuButton}<span className="quiet">Round {result.round}</span></header>
          <section className="panel">
            <h1 className="title">{result.winner === shown.you?.name ? 'You win the round' : result.winner ? `${result.winner} wins the round` : 'Round over'}</h1>
            <table className="scores">
              <thead><tr><th scope="col"><span className="sr-only">Player</span></th><th scope="col">Round</th><th scope="col">Total</th></tr></thead>
              <tbody>
                {result.players.map((player) => (
                  <tr key={player.name} className={player.left ? 'away' : ''}>
                    <th scope="row">{player.name}</th>
                    <td>{player.points > 0 ? `+${player.points}` : player.points}</td>
                    <td>{player.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {canAddBot && <button type="button" className="text-button add" onClick={() => socketRef.current?.emit('add_bot')}>+ Computer</button>}
            {shown.isHost && seated.some((player) => player.bot) && <LevelPicker level={shown.botLevel} onPick={(next) => socketRef.current?.emit('set_bot_level', next)} />}
            {error && <p className="error" role="alert">{error}</p>}
          </section>
          <footer className="foot">{action}</footer>
          {overlays}
        </main>
      );
    }

    return (
      <main className="screen">
        <header className="bar">{menuButton}</header>
        <section className="panel">
          {shown.you?.waiting
            ? <h1 className="title">Next round</h1>
            : <><p className="quiet">Code</p><p className="code">{shown.roomCode}</p></>}
          {seats}
          {error && <p className="error" role="alert">{error}</p>}
        </section>
        <footer className="foot">
          {seated.length < 2 && shown.isHost
            ? <button type="button" className="primary" onClick={invite}>{copied ? 'Link copied' : 'Invite'}</button>
            : <>{shown.isHost && <button type="button" className="secondary" onClick={invite}>{copied ? 'Link copied' : 'Invite'}</button>}{shown.you?.waiting ? <p className="quiet">Dealing you in next round</p> : action}</>}
        </footer>
        {overlays}
      </main>
    );
  }

  if (hasSession && !error) return <main className="screen centred"><p className="quiet">Loading…</p>{overlays}</main>;

  const backBar = <header className="bar"><button type="button" className="icon-button" onClick={back} aria-label="Back">‹</button>{menuButton}</header>;
  const nameField = (
    <>
      <label htmlFor="name">Name</label>
      <input id="name" value={name} maxLength={16} autoComplete="nickname" enterKeyHint="go" onChange={(event) => setName(event.target.value)} />
    </>
  );

  if (screen === 'alone') {
    return (
      <main className="screen">
        {backBar}
        <form className="panel" onSubmit={(event) => send(event, 1)}>
          <LevelPicker level={level} onPick={(next) => { setLevel(next); window.localStorage.setItem(LEVEL_KEY, next); }} />
          <h1 className="title">Players</h1>
          <div className="choices">
            {[2, 3, 4].map((count) => <button key={count} type="button" className="choice" aria-label={`${count} players: you and ${count - 1} computer`} onClick={(event) => send(event, count - 1)}>{count}</button>)}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
        {overlays}
      </main>
    );
  }

  if (screen === 'friends' || screen === 'join') {
    const joining = screen === 'join';
    return (
      <main className="screen">
        {backBar}
        <form className="panel" onSubmit={send}>
          {joining && roomInfo?.hostName && <h1 className="title">{roomInfo.hostName}’s game</h1>}
          {joining && !inviteCode() && (
            <>
              <label htmlFor="code">Code</label>
              <input id="code" value={code} maxLength={6} autoCapitalize="characters" autoComplete="off" spellCheck={false} onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            </>
          )}
          {joining && roomInfo === null && <p className="error">No room with that code.</p>}
          {nameField}
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="primary">{joining ? 'Join' : 'Create room'}</button>
        </form>
        {overlays}
      </main>
    );
  }

  return (
    <main className="screen home">
      <header className="bar">{menuButton}</header>
      <h1 className="logo" aria-label="Ten Up"><span className="c-red">10</span><span>Up</span></h1>
      {error && <p className="error" role="alert">{error}</p>}
      <nav className="home-actions" aria-label="Play">
        <button type="button" className="primary" onClick={() => go('alone')}>Play</button>
        <button type="button" className="secondary" onClick={() => go('friends')}>With friends</button>
        <button type="button" className="secondary" onClick={() => go('join')}>Join</button>
      </nav>
      {overlays}
    </main>
  );
}
