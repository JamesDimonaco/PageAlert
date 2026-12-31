// Makes public/huts.wav, the sound of the hut video. Every note is made here, so nothing needs a licence.
import { mkdirSync, writeFileSync } from "node:fs";
import { CUES } from "../src/hut.ts";

const RATE = 48000;
const STEP = 0.4;
const { CANCEL, ASK, WATCH, OPEN, TELL, GONE, END } = CUES;
const N = Math.round(CUES.length * RATE);
const dry = [new Float32Array(N), new Float32Array(N)];
const wet = [new Float32Array(N), new Float32Array(N)];

let seed = 7;
/** The same "random" numbers every run, so the file does not change. */
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = () => random() * 2 - 1;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** Adds `sample(seconds in)` from `at` for `length` seconds. `pan` is -1 to 1, `send` is how much goes to the reverb. */
function add(at, length, { gain, pan = 0, send = 0.2 }, sample) {
  const start = Math.round(at * RATE);
  const sides = [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)];
  for (let i = 0; i < length * RATE && start + i < N; i++) {
    const value = sample(i / RATE) * gain;
    for (const side of [0, 1]) {
      dry[side][start + i] += value * sides[side];
      wet[side][start + i] += value * sides[side] * send;
    }
  }
}

const TAU = Math.PI * 2;
/** Up over `attack`, and down over `release` at the end. */
const swell = (t, length, attack, release) => Math.min(1, t / attack, Math.max(0, (length - t) / release));

function pad(at, length, notes, gain) {
  const whole = length + 0.9;
  for (const [i, note] of notes.entries()) {
    for (const [detune, pan] of [[-0.06, -0.7], [0.06, 0.7]]) {
      const f = hz(note + detune);
      const phase = random() * TAU;
      add(at, whole, { gain: gain / notes.length, pan, send: 0.5 }, (t) => {
        let sum = 0;
        for (let h = 1; h <= 6; h++) sum += Math.sin(TAU * f * h * t + phase * h) / h ** 1.9;
        return sum * swell(t, whole, 0.45, 0.9) * (0.9 + 0.1 * Math.sin(TAU * 0.3 * t + i));
      });
    }
  }
}

/** Like a thumb piano. */
const pluck = (at, note, gain, pan = 0) =>
  add(at, 1.4, { gain, pan, send: 0.45 }, (t) => {
    const f = hz(note);
    return Math.min(1, t / 0.003) * (Math.sin(TAU * f * t) * Math.exp(-4 * t) + 0.45 * Math.sin(TAU * f * 2 * t) * Math.exp(-7 * t) + 0.22 * Math.sin(TAU * f * 5.4 * t) * Math.exp(-22 * t));
  });

const bell = (at, note, gain, pan = 0) =>
  add(at, 2.2, { gain, pan, send: 0.55 }, (t) => {
    const f = hz(note);
    return Math.min(1, t / 0.002) * (Math.sin(TAU * f * t) * Math.exp(-2.6 * t) + 0.4 * Math.sin(TAU * f * 2.01 * t) * Math.exp(-5 * t) + 0.18 * Math.sin(TAU * f * 3.98 * t) * Math.exp(-11 * t));
  });

const bass = (at, length, note, gain) =>
  add(at, length, { gain, send: 0.05 }, (t) => (Math.sin(TAU * hz(note) * t) + 0.35 * Math.sin(TAU * hz(note) * 2 * t) + 0.12 * Math.sin(TAU * hz(note) * 3 * t)) * swell(t, length, 0.03, 0.25));

const kick = (at, gain) => add(at, 0.35, { gain, send: 0.05 }, (t) => Math.sin(TAU * (48 * t + 3.2 * (1 - Math.exp(-28 * t)))) * Math.exp(-10 * t) * Math.min(1, t / 0.002));

function tap(at, gain, pan) {
  let low = 0;
  const f = 1500 + random() * 900;
  add(at, 0.035, { gain, pan, send: 0.12 }, (t) => {
    const n = noise();
    low += (n - low) * 0.35;
    return ((n - low) * 0.5 + Math.sin(TAU * f * t) * 0.35) * Math.exp(-160 * t);
  });
}

/** A check passing over the calendar: soft air that moves from left to right. */
function sweep(at, length, gain) {
  for (const pan of [-0.8, 0.8]) {
    let low = 0;
    let band = 0;
    add(at, length, { gain, pan, send: 0.3 }, (t) => {
      const along = t / length;
      const cutoff = 2 * Math.sin((Math.PI * (500 + 1900 * along)) / RATE);
      low += cutoff * band;
      band += cutoff * (noise() - low - 0.5 * band);
      return band * Math.sin(Math.PI * along) ** 2 * (pan < 0 ? 1 - along : along);
    });
  }
}

// Phone speakers play little below 300 Hz, so the tune is louder than the chords and the bass.
// D major. Chords as [bass, pad, arpeggio].
const Bm = [35, [47, 54, 62, 66], [66, 71, 74, 78]];
const G = [31, [43, 55, 62, 71], [67, 71, 74, 79]];
const D = [38, [50, 57, 62, 66], [66, 69, 74, 81]];
const A = [33, [45, 57, 64, 69], [69, 73, 76, 81]];

/** `every`: steps between arpeggio notes, or 0 for none. `beat`: with a soft drum. */
function bar(at, steps, [root, chord, notes], { padGain = 0.15, every = 0, arp = 0.17, low = 0.09, beat = false } = {}) {
  const length = steps * STEP;
  pad(at, length, chord, padGain);
  if (low) bass(at, length, root + 12, low);
  if (every) {
    const order = [0, 2, 1, 3, 2, 1];
    for (let i = 0; i * every < steps - 0.01; i++) pluck(at + i * every * STEP, notes[order[i % order.length]], arp * (i % 2 ? 0.75 : 1), i % 2 ? 0.45 : -0.45);
  }
  if (beat) for (let i = 0; i < steps; i += 2) kick(at + i * STEP, 0.32);
}

bar(0, CANCEL / STEP, Bm, { padGain: 0.13, low: 0.06 });
bar(CANCEL, 6, G, { every: 2 });
bar(ASK, 6, Bm, { every: 2, arp: 0.14 });
bar(ASK + 6 * STEP, 6, G, { every: 1, arp: 0.14 });
bar(WATCH, 4, D, { every: 1, beat: true });
bar(WATCH + 4 * STEP, 4, A, { every: 1, beat: true });
bar(OPEN, 6, G, { every: 0.5, arp: 0.2, padGain: 0.19, low: 0.12, beat: true });
bar(TELL, 4, D, { every: 0.5, arp: 0.17, padGain: 0.17, low: 0.11, beat: true });
bar(TELL + 4 * STEP, 4, A, { every: 0.5, arp: 0.17, padGain: 0.17, low: 0.11, beat: true });
bar(GONE, 8, Bm, { every: 4, arp: 0.12, padGain: 0.14, low: 0.08 });
bar(END, 4, G, { every: 1, arp: 0.19, padGain: 0.17, low: 0.1, beat: true });
bar(END + 4 * STEP, 5, D, { every: 1, arp: 0.15, padGain: 0.17, low: 0.1 });

for (const at of CUES.checks) sweep(at, 1.3, 0.2);

for (let t = CUES.typing.from; t < CUES.typing.from + CUES.typing.length; t += 0.07 + random() * 0.06) tap(t, 0.22 + random() * 0.1, noise() * 0.3);

// The trip opens: a quick run up.
for (const [i, note] of [74, 79, 83, 86].entries()) bell(OPEN + i * 0.07, note, 0.1, i * 0.2 - 0.3);
// The email.
bell(CUES.email, 81, 0.2, -0.1);
bell(CUES.email + 0.14, 86, 0.22, 0.1);
// Gone again: the same two notes, low and the other way round.
bell(GONE + 0.3, 66, 0.12, 0.1);
bell(GONE + 0.55, 59, 0.13, -0.1);
kick(GONE, 0.4);
bell(END + 4 * STEP, 86, 0.09);

/** A small hall: Schroeder's combs and all-passes, a little different on each side. */
function reverb(input, spread) {
  const out = new Float32Array(N);
  for (const size of [1557, 1617, 1491, 1422, 1277, 1356]) {
    const buffer = new Float32Array(size + spread);
    let damped = 0;
    for (let i = 0, at = 0; i < N; i++, at = (at + 1) % buffer.length) {
      out[i] += buffer[at];
      damped += (buffer[at] - damped) * 0.6;
      buffer[at] = input[i] + damped * 0.83;
    }
  }
  for (const size of [556, 441, 341]) {
    const buffer = new Float32Array(size + spread);
    for (let i = 0, at = 0; i < N; i++, at = (at + 1) % buffer.length) {
      const held = buffer[at];
      buffer[at] = out[i] + held * 0.5;
      out[i] = held - out[i];
    }
  }
  return out;
}

const mix = dry.map((channel, side) => {
  const hall = reverb(wet[side], side * 23);
  return channel.map((value, i) => Math.tanh((value + hall[i] * 0.16) * 1.1));
});
const peak = Math.max(...mix.map((channel) => channel.reduce((most, value) => Math.max(most, Math.abs(value)), 0)));

const file = Buffer.alloc(44 + N * 4);
file.write("RIFF", 0);
file.writeUInt32LE(36 + N * 4, 4);
file.write("WAVEfmt ", 8);
file.writeUInt32LE(16, 16);
file.writeUInt16LE(1, 20);
file.writeUInt16LE(2, 22);
file.writeUInt32LE(RATE, 24);
file.writeUInt32LE(RATE * 4, 28);
file.writeUInt16LE(4, 32);
file.writeUInt16LE(16, 34);
file.write("data", 36);
file.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  const fade = Math.min(1, i / (0.05 * RATE), (N - i) / (1.2 * RATE));
  for (const side of [0, 1]) file.writeInt16LE(Math.round((mix[side][i] / peak) * fade * 0.7 * 32767), 44 + i * 4 + side * 2);
}
mkdirSync(new URL("../public/", import.meta.url), { recursive: true });
writeFileSync(new URL("../public/huts.wav", import.meta.url), file);
