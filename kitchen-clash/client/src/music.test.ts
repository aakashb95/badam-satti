import { expect, it } from 'vitest';
import { isMusicOn } from './music';

it('keeps music off for a player who never turned it on', () => {
  window.localStorage.clear();
  expect(isMusicOn()).toBe(false);
});
