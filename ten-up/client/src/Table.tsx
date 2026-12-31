import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Card, { Face, cardLabel } from './Card';
import { COLOURS, columns, targetFor } from './rules';
import type { Card as CardData, GameState, Source } from './types';

// How many dealt hand cards show at once.
const FAN_SIZE = 3;

interface Props {
  state: GameState;
  menu: ReactNode;
  // Sends a play; `reactionMs` is the time since the target pile was painted.
  onPlay: (source: Source, reactionMs: number | undefined) => Promise<string>;
  onFlip: () => void;
  beatenAt: number;
}

// The game table. Everything a player watches is in the bottom half: the
// shared piles by colour, filling from the bottom, then your row, and one
// line with your stack, the dealt hand cards and the Deal button. It never
// scrolls.
export default function Table({ state, menu, onPlay, onFlip, beatenAt }: Props) {
  const you = state.you!;
  const playing = state.phase === 'playing';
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
  const canDeal = playing && (you.handCount > 0 || you.openCount > 0);

  return (
    <main className="table-screen">
      <header className="table-bar">{menu}</header>

      <section className="middle" aria-label="Piles" style={{ ['--slots' as string]: slots }}>
        {COLOURS.map((colour) => (
          <div key={colour} className={`lane c-${colour}`}>
            {Array.from({ length: slots }, (_, index) => {
              // The first pile of a colour sits at the bottom, nearest your cards.
              const pile = byColour[colour][slots - 1 - index];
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
          <div className={`stack${you.stackCount > 1 ? ' deep' : ''}`}>
            <Card card={you.stackTop} label="Stack" hidden={hidden} state={cardState('stack')} onTap={() => you.stackTop && tap('stack', you.stackTop)} />
          </div>
          {/* The dealt hand cards. The playable one is always in the same
              place, under the middle row card; the two before it show above it. */}
          <div className="fan">
            {you.openFan.map((card, index) => {
              const top = index === you.openFan.length - 1;
              return (
                <div key={card.id} className="fanned" style={{ ['--i' as string]: FAN_SIZE - you.openFan.length + index }}>
                  {top
                    ? <Card card={card} label="Hand" state={cardState('open')} onTap={() => tap('open', card)} />
                    : <span className={`card c-${card.colour}`} aria-hidden="true"><Face card={card} /></span>}
                </div>
              );
            })}
          </div>
          {/* One fixed, card-sized target for the most frequent action. Like a
              card, it acts on touch-down; a click with no pointer is the keyboard. */}
          <button
            type="button"
            className="card back deal"
            disabled={!canDeal}
            aria-label="Deal 3 cards"
            onPointerDown={(event) => { if (event.button === 0) onFlip(); }}
            onClick={(event) => { if (event.detail === 0) onFlip(); }}
          >
            <span className="deal-word">Deal</span>
          </button>
        </div>
      </section>
    </main>
  );
}
