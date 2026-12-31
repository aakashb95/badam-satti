import type { Card as CardData, Colour } from './types';

// Each colour also has its own shape, so the cards read without colour too.
const SHAPES: Record<Colour, string> = { red: '●', blue: '■', green: '▲', gold: '◆' };
const COLOUR_NAMES: Record<Colour, string> = { red: 'red', blue: 'blue', green: 'green', gold: 'yellow' };

export const cardLabel = (card: Pick<CardData, 'colour' | 'value'>) => `${COLOUR_NAMES[card.colour]} ${card.value}`;

export function Face({ card }: { card: Pick<CardData, 'colour' | 'value'> }) {
  return (
    <>
      <span className="corner" aria-hidden="true"><b>{card.value}</b><i>{SHAPES[card.colour]}</i></span>
      <span className="number" aria-hidden="true">{card.value}</span>
    </>
  );
}

interface Props {
  card: CardData | null;
  label?: string;
  count?: number;
  state?: 'sending' | 'shake' | null;
  hidden?: boolean;
  onTap?: () => void;
}

// One of your cards. A tap sends it to the pile it fits. It goes on
// touch-down, which is faster than waiting for the click; a click with no
// pointer (keyboard) still plays it.
export default function Card({ card, label, count, state = null, hidden = false, onTap }: Props) {
  if (!card || hidden) {
    return (
      <span className={`card ${card || hidden ? 'back' : 'empty'}`} aria-hidden={!label} aria-label={label}>
        {count !== undefined && <b className="count">{count}</b>}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`card c-${card.colour}${state ? ` ${state}` : ''}`}
      aria-label={label ? `${label}: ${cardLabel(card)}` : cardLabel(card)}
      onPointerDown={(event) => { if (event.button === 0) onTap?.(); }}
      onClick={(event) => { if (event.detail === 0) onTap?.(); }}
    >
      <Face card={card} />
      {count !== undefined && <b className="count">{count}</b>}
    </button>
  );
}
