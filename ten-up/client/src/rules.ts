import type { Card, Colour, Pile } from './types';

export const COLOURS: Colour[] = ['red', 'blue', 'green', 'gold'];

// Where a tapped card goes: 'new' for a 1, the pile of its colour showing
// the number below it, or null when it fits nowhere. The server decides.
export function targetFor(card: Card, piles: Pile[]): Pile | 'new' | null {
  if (card.value === 1) return 'new';
  return piles.find((pile) => pile.colour === card.colour && pile.value === card.value - 1) ?? null;
}

// The middle, one column per colour, oldest pile first, so piles keep their place.
export function columns(piles: Pile[]): Record<Colour, Pile[]> {
  const byColour = { red: [], blue: [], green: [], gold: [] } as Record<Colour, Pile[]>;
  [...piles].sort((a, b) => a.id - b.id).forEach((pile) => byColour[pile.colour].push(pile));
  return byColour;
}
