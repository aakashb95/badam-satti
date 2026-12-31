import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Card, { Face, cardLabel } from './Card';
import { COLOURS, columns, targetFor } from './rules';
import type { Card as CardData, GameState, Source } from './types';

interface Props {
  state: GameState;
  menu: ReactNode;
  // Sends a play; `reactionMs` is the time since the target pile was painted.
  onPlay: (source: Source, reactionMs: number | undefined) => Promise<string>;
  onFlip: () => void;
  beatenAt: number;
}

// The game table: other players along the top, the shared piles in the
// middle by colour, your row, stack and hand at the bottom. It never scrolls.
export default function Table({ state, menu, onPlay, onFlip, beatenAt }: Props) {
  const you = state.you!;
  const playing = state.phase === 'playing';
  const others = state.players.filter((player) => !player.isYou && !player.waiting);
  // When each pile's top card was painted, so a tap's reaction time leaves out network lag.
  const paintedRef = useRef(new Map<number, { value: number; at: number }>());
  const [sending, setSending] = useState<Source | null>(null);
  const [shaking, setShaking] = useState<{ source: Source; key: number } | null>(null);
  const lastSourceRef = useRef<Source | null>(null);

  const pileKey = state.piles.map((pile) => `${pile.id}:${pile.value}`).join(',');
  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const at = performance.now();
      const painted = paintedRef.current;
      state.piles.forEach((pile) => {
        if (painted.get(pile.id)?.value !== pile.value) painted.set(pile.id, { value: pile.value, at });
      });
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pileKey]);

  const shake = (source: Source) => {
    setShaking({ source, key: performance.now() });
    navigator.vibrate?.(40);
  };

  // Someone else got the pile first: the card you sent shakes.
  useEffect(() => {
    if (beatenAt && lastSourceRef.current) shake(lastSourceRef.current);
  }, [beatenAt]);

  useEffect(() => {
    if (!shaking) return undefined;
    const timer = window.setTimeout(() => setShaking(null), 420);
    return () => window.clearTimeout(timer);
  }, [shaking]);

  const tap = (source: Source, card: CardData) => {
    if (!playing || sending) return;
    const target = targetFor(card, state.piles);
    if (!target) return shake(source);
    const painted = target === 'new' ? undefined : paintedRef.current.get(target.id);
    const reactionMs = painted && target !== 'new' && painted.value === target.value ? Math.round(performance.now() - painted.at) : undefined;
    lastSourceRef.current = source;
    setSending(source);
    void onPlay(source, reactionMs).then((result) => {
      setSending(null);
      if (result === 'no_pile' || result === 'stale') shake(source);
    });
  };

  const cardState = (source: Source) => (shaking?.source === source ? 'shake' : sending === source ? 'sending' : null);
  const byColour = columns(state.piles);
  const slots = Math.max(2, state.players.filter((player) => !player.waiting).length);
  const hidden = !playing;
  // The hand shows while it has cards to turn, or turned cards to take back.
  const deck = you.handCount > 0 || you.openCount > 0;
  const layers = Math.max(1, (deck ? 1 : 0) + you.openFan.length);
  const flipTap = (event: React.PointerEvent) => { if (event.button === 0) onFlip(); };
  const flipKey = (event: React.MouseEvent) => { if (event.detail === 0) onFlip(); };

  return (
    <main className="table-screen" style={{ ['--row' as string]: Math.max(you.row.length, 3) }}>
      <header className="table-bar">
        {menu}
        <ul className="others" aria-label="Cards left in each stack">
          <li className="you"><span className="who">You</span><b aria-label={`${you.stackCount} left in your stack`}>{you.stackCount}</b></li>
          {others.map((player) => (
            <li key={player.name} className={player.connected ? '' : 'away'}>
              <span className="who">{player.name}</span>
              <b aria-label={`${player.stackCount} left in stack`}>{player.stackCount}</b>
            </li>
          ))}
        </ul>
      </header>

      <section className="middle" aria-label="Piles" style={{ ['--slots' as string]: slots }}>
        {COLOURS.map((colour) => (
          <div key={colour} className={`lane c-${colour}`}>
            {Array.from({ length: slots }, (_, index) => {
              const pile = byColour[colour][index];
              const fresh = pile && state.lastPlay?.pileId === pile.id && state.lastPlay.value === pile.value;
              return pile
                ? <span key={`${pile.id}:${pile.value}`} className={`pile c-${colour}${fresh ? ' fresh' : ''}`} aria-label={`Pile ${cardLabel(pile)}`}><Face card={pile} /></span>
                : <span key={`empty-${index}`} className="pile empty" aria-hidden="true" />;
            })}
          </div>
        ))}
        {state.phase === 'countdown' && <p className="countdown" role="status">{Math.max(1, Math.ceil((state.countdownMs ?? 0) / 1000))}</p>}
      </section>

      <section className="mine" aria-label="Your cards">
        <div className="row">
          {you.row.map((card, index) => {
            const source = `row:${index}` as Source;
            return <Card key={card?.id ?? `slot-${index}`} card={card} hidden={hidden && Boolean(card)} state={cardState(source)} onTap={() => card && tap(source, card)} />;
          })}
        </div>
        <div className="base">
          <div className={`slot stack${you.stackCount > 1 ? ' deep' : ''}`}>
            <Card card={you.stackTop} label="Stack" hidden={hidden} state={cardState('stack')} onTap={() => you.stackTop && tap('stack', you.stackTop)} />
          </div>
          <div className="slot hand">
            {/* The face-down hand sits under the fan's left edge. A tap on it or
                on a covered card turns over 3; a tap on the top card plays it. */}
            <div className="fan" style={{ ['--fan' as string]: layers }}>
              {deck && (
                <div className="fanned" style={{ ['--i' as string]: 0 }}>
                  <button type="button" className="card back deck" disabled={!playing} onPointerDown={flipTap} onClick={flipKey} aria-label={you.handCount ? `Turn over 3 of ${you.handCount}` : 'Turn the hand over again'}>
                    {you.openFan.length === 0 && <b className="count">{you.handCount || '↻'}</b>}
                  </button>
                </div>
              )}
              {you.openFan.map((card, index) => {
                const top = index === you.openFan.length - 1;
                return (
                  <div key={card.id} className="fanned" style={{ ['--i' as string]: index + (deck ? 1 : 0) }}>
                    {top
                      ? <Card card={card} label="Hand" hidden={hidden} state={cardState('open')} onTap={() => tap('open', card)} />
                      : <button type="button" className={`card c-${card.colour}`} tabIndex={-1} aria-hidden="true" disabled={!playing} onPointerDown={flipTap}>{hidden ? null : <Face card={card} />}</button>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
