// Short synthesised sounds, played after the server's verdict.
const SOUND_KEY = 'ten-up-sound';
let context: AudioContext | null = null;

export const isSoundOn = () => window.localStorage.getItem(SOUND_KEY) !== 'off';
export const setSoundOn = (on: boolean) => window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');

// Phones only let audio start inside a real tap, so this runs on taps until it is running.
export function unlockAudio() {
  if (!context) {
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'playback';
    context = new AudioContextClass();
  }
  if (context.state !== 'running') void context.resume();
}

function tones(notes: Array<[frequency: number, startS: number, lengthS: number]>, type: OscillatorType, volume: number) {
  if (!context || context.state !== 'running' || !isSoundOn() || document.hidden) return;
  const start = context.currentTime;
  for (const [frequency, offset, length] of notes) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(volume, start + offset + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start + offset);
    oscillator.stop(start + offset + length + 0.02);
  }
}

export const playMine = () => tones([[620, 0, 0.08]], 'triangle', 0.16);
export const playOther = () => tones([[330, 0, 0.05]], 'sine', 0.05);
export const playBeaten = () => tones([[170, 0, 0.16]], 'square', 0.05);
export const playRoundEnd = () => tones([[523, 0, 0.12], [659, 0.1, 0.12], [784, 0.2, 0.26]], 'triangle', 0.16);
