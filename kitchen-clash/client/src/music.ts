import { audioContext } from './sounds';

// Background music: the six calm café tracks Badam 7 plays (see
// public/music/CREDITS.txt), in a loop on every screen at a gentle volume.
// Badam always opens on Shanghai, so Kitchen Clash plays them in its own
// order: it opens on Morning Routine and leaves Shanghai for last. It is off
// until the player turns it on in the menu; once on, it starts on the first
// tap of each visit because browsers only allow sound after one. It pauses
// while the tab is hidden.
const MUSIC_KEY = 'kitchen-clash-music';
const VOLUME = 0.2;
const TRACKS = ['morning-routine.mp3', 'chamomile.mp3', 'while-coffee-brews.mp3', 'zephyr.mp3', 'slow-melt.mp3', 'shanghai.mp3'];

let player: HTMLAudioElement | null = null;
let trackIndex = 0;

export const isMusicOn = () => window.localStorage.getItem(MUSIC_KEY) === 'on';

function getPlayer(): HTMLAudioElement {
  if (player) return player;
  player = new Audio();
  player.preload = 'none';
  player.addEventListener('ended', () => {
    trackIndex = (trackIndex + 1) % TRACKS.length;
    play();
  });
  // A track that fails to load is skipped instead of stopping the music.
  player.addEventListener('error', () => {
    trackIndex = (trackIndex + 1) % TRACKS.length;
    window.setTimeout(play, 1_000);
  });
  // iPhones ignore an audio element's volume, so route it through the shared
  // audio context and set the level there.
  const ctx = audioContext();
  if (ctx) {
    const gain = ctx.createGain();
    gain.gain.value = VOLUME;
    ctx.createMediaElementSource(player).connect(gain).connect(ctx.destination);
  } else {
    player.volume = VOLUME;
  }
  return player;
}

function play() {
  if (!isMusicOn() || document.hidden) return;
  const audio = getPlayer();
  const source = `${import.meta.env.BASE_URL}music/${TRACKS[trackIndex]}`;
  if (!audio.src.endsWith(source)) audio.src = source;
  void audio.play().catch(() => undefined);
}

export function setMusicOn(on: boolean) {
  window.localStorage.setItem(MUSIC_KEY, on ? 'on' : 'off');
  if (on) play();
  else player?.pause();
}

// Called on every tap: starts the music the first time it is allowed.
export function resumeMusicIfOn() {
  if (player && !player.paused) return;
  play();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) player?.pause();
  else if (player) play();
});
