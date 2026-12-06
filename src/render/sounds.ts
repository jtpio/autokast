import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SoundSource } from '../types.ts';
import type { ResolvedOptions } from './defaults.ts';
import { requestAudio } from './elevenlabs.ts';
import { readFfmpeg } from './encoder.ts';
import type { TimedEvent } from './timeline.ts';

/**
 * Directory of the sounds that the ElevenLabs API makes, in the session directory. A
 * sound is made once: a new render with the same description uses it again.
 */
export const SOUNDS_DIR = 'sounds';

/**
 * Sample rate of the sounds, in hertz.
 */
export const SAMPLE_RATE = 48000;

/**
 * Level of each kind of sound, as a share of the volume. A key is softer than a click.
 */
const LEVEL = { press: 1, release: 0.5, key: 0.6 };

/**
 * A key less than this time after the key before it has no sound, in milliseconds: the
 * keys of a fast part of the video would else make one noise.
 */
const KEY_GAP = 70;

/**
 * Longest sound that a file or the ElevenLabs API gives, in seconds.
 */
const MAX_SOUND = 3;

/**
 * Length of the sound that the ElevenLabs API makes, in seconds: the shortest that the
 * API permits.
 */
const GENERATED_SOUND = 0.5;

/**
 * Number of built-in sounds of each kind. The sounds of one kind are a little different,
 * so that a run of clicks or keys does not sound like a machine.
 */
const CLICK_VARIANTS = 5;
const KEY_VARIANTS = 12;

/**
 * Directory of the built-in key sounds in the package: recordings of key presses on a
 * mechanical keyboard. This path is the same from the source and from the build.
 */
const KEY_SOUNDS = fileURLToPath(new URL('../../assets/sounds/', import.meta.url));

/**
 * One sound in the video, at the output time `at`: the mouse button goes down (`press`)
 * or up (`release`), or a key.
 */
export interface SoundCue {
  kind: 'press' | 'release' | 'key';
  at: number;
}

/**
 * The sounds of each kind: mono samples at SAMPLE_RATE, with a peak of 1. A kind with no
 * sound has an empty list.
 */
export type SoundBank = Record<SoundCue['kind'], Float32Array[]>;

/**
 * Finds the sounds of a video from its events in output time order. The built-in click
 * has a sound when the button goes up too; a click from a file or a description is one
 * full sound.
 */
export function planSounds(events: TimedEvent[], sounds: ResolvedOptions['sounds']): SoundCue[] {
  if (!sounds.enabled) return [];
  const cues: SoundCue[] = [];
  let lastKey = -Infinity;
  for (const event of events) {
    if (event.type === 'mouseDown' && sounds.click !== false) {
      cues.push({ kind: 'press', at: event.out });
    } else if (event.type === 'mouseUp' && sounds.click === true) {
      cues.push({ kind: 'release', at: event.out });
    } else if (event.type === 'key' && sounds.key !== false && event.out - lastKey >= KEY_GAP) {
      cues.push({ kind: 'key', at: event.out });
      lastKey = event.out;
    }
  }
  return cues;
}

/**
 * A source of numbers from 0 to 1 that gives the same sequence for the same seed.
 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The shape of a built-in click sound: a hit on a small hard part. A burst of noise is the
 * contact, and tones that fade fast are the part that rings. Times are milliseconds.
 */
interface Strike {
  length: number;
  /**
   * Frequency in hertz, level and decay time of each tone.
   */
  tones: [hz: number, level: number, decay: number][];
  /**
   * The noise keeps the frequencies from `low` to `high`, in hertz.
   */
  noise: { level: number; decay: number; low: number; high: number };
}

const PRESS: Strike = {
  length: 45,
  tones: [
    [1250, 0.3, 5],
    [3100, 0.55, 3.4],
    [4700, 0.8, 2.6],
    [6500, 1, 2.1],
    [9400, 0.45, 1.4],
  ],
  noise: { level: 0.9, decay: 1.1, low: 2500, high: 12000 },
};

const RELEASE: Strike = {
  length: 35,
  tones: [
    [1500, 0.2, 4],
    [3700, 0.5, 2.7],
    [5600, 0.8, 2.1],
    [7700, 1, 1.7],
    [11000, 0.4, 1.1],
  ],
  noise: { level: 0.7, decay: 0.9, low: 3500, high: 14000 },
};

/**
 * Makes one built-in click sound. `rand` moves each tone a little, which gives the variants.
 */
function strike(shape: Strike, rand: () => number): Float32Array {
  const samples = new Float32Array(Math.round((shape.length * SAMPLE_RATE) / 1000));
  const perMs = SAMPLE_RATE / 1000;
  for (const [hz, level, decay] of shape.tones) {
    const step = (2 * Math.PI * hz * (0.94 + 0.12 * rand())) / SAMPLE_RATE;
    const gain = level * (0.75 + 0.5 * rand());
    const fall = decay * (0.85 + 0.3 * rand()) * perMs;
    const phase = 2 * Math.PI * rand();
    for (let i = 0; i < samples.length; i++) {
      samples[i] += gain * Math.exp(-i / fall) * Math.sin(phase + step * i);
    }
  }
  const { level, decay, low, high } = shape.noise;
  const smooth = 1 - Math.exp((-2 * Math.PI * high) / SAMPLE_RATE);
  const keep = Math.exp((-2 * Math.PI * low) / SAMPLE_RATE);
  let soft = 0;
  let before = 0;
  let sharp = 0;
  for (let i = 0; i < samples.length; i++) {
    soft += smooth * (rand() * 2 - 1 - soft);
    sharp = keep * (sharp + soft - before);
    before = soft;
    samples[i] += level * Math.exp(-i / (decay * perMs)) * sharp * 2;
  }
  // A short rise at the start and a fall at the end: the sound starts and ends at zero.
  const rise = Math.round(0.25 * perMs);
  const end = Math.round(samples.length / 4);
  for (let i = 0; i < rise; i++) samples[i] *= i / rise;
  for (let i = 0; i < end; i++) samples[samples.length - 1 - i] *= i / end;
  return normalize(samples);
}

/**
 * Gives the samples a peak of 1.
 */
function normalize(samples: Float32Array): Float32Array {
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  return peak > 0 ? samples.map((value) => value / peak) : samples;
}

/**
 * The built-in sounds of a click, which the code makes: they need no file, and they are
 * the same each time.
 */
export function clickSounds(): Pick<SoundBank, 'press' | 'release'> {
  const variants = (shape: Strike, seed: number) => {
    const rand = random(seed);
    return Array.from({ length: CLICK_VARIANTS }, () => strike(shape, rand));
  };
  return { press: variants(PRESS, 11), release: variants(RELEASE, 23) };
}

/**
 * Removes the silence before and after a sound, and gives it a peak of 1. Returns null
 * for silence.
 */
export function trimSound(samples: Float32Array): Float32Array | null {
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  if (peak < 1e-4) return null;
  const perMs = SAMPLE_RATE / 1000;
  const first = samples.findIndex((value) => Math.abs(value) > 0.05 * peak);
  const last = samples.findLastIndex((value) => Math.abs(value) > 0.01 * peak);
  const from = Math.max(0, first - perMs);
  const sound = samples.slice(from, Math.min(samples.length, last + 10 * perMs));
  const fade = Math.min(sound.length, 5 * perMs);
  for (let i = 0; i < fade; i++) sound[sound.length - 1 - i] *= i / fade;
  return normalize(sound);
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * Reads an audio file as mono samples at SAMPLE_RATE, without the silence around the sound.
 */
async function readSound(file: string, ffmpeg: string): Promise<Float32Array> {
  if (!(await exists(file))) throw new Error(`Cannot read the sound file "${file}".`);
  // prettier-ignore
  const { stdout } = await readFfmpeg(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-t', String(MAX_SOUND), '-i', file, '-map', '0:a:0',
    '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1',
  ]).catch((error: Error) => {
    throw new Error(`Cannot read the sound file "${file}": ${error.message}`);
  });
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  const sound = trimSound(samples);
  if (!sound) throw new Error(`The sound file "${file}" has no sound.`);
  return sound;
}

/**
 * Returns the file of the sound that the ElevenLabs API makes from a description. The
 * file stays in `dir`.
 */
async function generateSound(dir: string, prompt: string, option: string): Promise<string> {
  const id = createHash('sha1').update(prompt).digest('hex').slice(0, 16);
  const file = path.join(dir, `${id}.mp3`);
  if (await exists(file)) return file;
  const body = { text: prompt, duration_seconds: GENERATED_SOUND };
  const audio = await requestAudio('sound-generation', body, option, `the sound "${prompt}"`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, audio);
  await writeFile(path.join(dir, `${id}.json`), JSON.stringify({ prompt }));
  return file;
}

/**
 * The sounds of one source that is not the built-in sound. `option` names the source in
 * the errors.
 */
async function sourceSounds(
  source: SoundSource,
  option: string,
  dir: string,
  ffmpeg: string,
): Promise<Float32Array[]> {
  if (typeof source === 'boolean') return [];
  if (typeof source === 'string') return [await readSound(path.resolve(source), ffmpeg)];
  if (Array.isArray(source)) {
    return Promise.all(source.map((file) => readSound(path.resolve(file), ffmpeg)));
  }
  if (!source.prompt) throw new Error(`The ${option} option needs a file or a prompt.`);
  return [await readSound(await generateSound(dir, source.prompt, option), ffmpeg)];
}

/**
 * The built-in sounds of a key: the recordings in the package.
 */
function keySounds(ffmpeg: string): Promise<Float32Array[]> {
  const files = Array.from(Array(KEY_VARIANTS).keys(), (i) =>
    path.join(KEY_SOUNDS, `key-${String(i + 1).padStart(2, '0')}.mp3`),
  );
  return Promise.all(files.map((file) => readSound(file, ffmpeg)));
}

/**
 * Returns the sounds of the clicks and the keys: the built-in sounds, the files of the
 * options, or sounds that the ElevenLabs API makes from a description and keeps in `dir`.
 */
export async function loadSounds(
  dir: string,
  sounds: ResolvedOptions['sounds'],
  ffmpeg: string,
): Promise<SoundBank> {
  const { click, key } = sounds;
  const builtIn = click === true ? clickSounds() : null;
  return {
    press: builtIn?.press ?? (await sourceSounds(click, 'sounds.click', dir, ffmpeg)),
    release: builtIn?.release ?? [],
    key:
      key === true ? await keySounds(ffmpeg) : await sourceSounds(key, 'sounds.key', dir, ffmpeg),
  };
}

/**
 * Mixes the sounds into mono samples at SAMPLE_RATE, for a video that shows the output
 * time range from `start` to `end`. Each cue gets one of the sounds of its kind, at a
 * level that changes a little from cue to cue.
 */
export function mixSounds(
  cues: SoundCue[],
  bank: SoundBank,
  start: number,
  end: number,
  volume: number,
): Float32Array {
  const perMs = SAMPLE_RATE / 1000;
  const mix = new Float32Array(Math.max(0, Math.ceil((end - start) * perMs)));
  const rand = random(1);
  const last = { press: -1, release: -1, key: -1 };
  for (const cue of cues) {
    // Each cue takes its numbers, also outside the range: a part of the video then
    // sounds the same as in the full video.
    const pick = rand();
    const gain = volume * LEVEL[cue.kind] * (0.8 + 0.2 * rand());
    const sounds = bank[cue.kind];
    if (!sounds.length) continue;
    let index = Math.floor(pick * sounds.length);
    if (index === last[cue.kind]) index = (index + 1) % sounds.length;
    last[cue.kind] = index;
    const sound = sounds[index];
    const offset = Math.round((cue.at - start) * perMs);
    const to = Math.min(sound.length, mix.length - offset);
    for (let i = Math.max(0, -offset); i < to; i++) mix[offset + i] += sound[i] * gain;
  }
  return mix;
}

/**
 * Mono samples as a 16-bit WAV file.
 */
export function wavFile(samples: Float32Array): Buffer {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + samples.length * 2, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(SAMPLE_RATE, 24);
  file.writeUInt32LE(SAMPLE_RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    file.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  return file;
}
