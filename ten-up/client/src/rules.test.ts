import { describe, expect, it } from 'vitest';
import { columns, targetFor } from './rules';
import type { Pile } from './types';

const piles: Pile[] = [
  { id: 3, colour: 'red', value: 4 },
  { id: 1, colour: 'red', value: 6 },
  { id: 2, colour: 'blue', value: 4 },
];

describe('where a tapped card goes', () => {
  it('starts a new pile with a 1', () => {
    expect(targetFor({ id: 'a', colour: 'gold', value: 1 }, piles)).toBe('new');
  });
  it('goes on the pile of its own colour showing the number below it', () => {
    expect(targetFor({ id: 'a', colour: 'red', value: 5 }, piles)).toEqual(piles[0]);
    expect(targetFor({ id: 'a', colour: 'blue', value: 5 }, piles)).toEqual(piles[2]);
  });
  it('fits nowhere when no pile of its colour shows the number below it', () => {
    expect(targetFor({ id: 'a', colour: 'green', value: 5 }, piles)).toBeNull();
    expect(targetFor({ id: 'a', colour: 'red', value: 4 }, piles)).toBeNull();
  });
  it('keeps piles in the order they were started within each colour', () => {
    expect(columns(piles).red.map((pile) => pile.id)).toEqual([1, 3]);
  });
});
