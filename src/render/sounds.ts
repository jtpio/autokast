import { SOUND_NAMES, SPRITE_DATA, type SoundName } from 'button-sounds';
import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KeyEvent, SoundSource } from '../types.ts';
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
 * The Button Sounds recordings of `sounds: true`: a mouse and a mechanical keyboard.
 */
export const DEFAULT_SOUNDS = { click: 'mx-master-3', key: 'hi75-soft' } satisfies Record<
  string,
  SoundName
>;

/**
 * Level of each kind of sound, as a share of the volume. A key is softer than a click.
 */
const LEVEL = { click: 1, key: 0.8, space: 0.8 };

/**
 * Loudness of each sound before its level, in LUFS: the mean of its takes, each one over
 * 400 ms. Most recordings are short clicks that reach a peak of 1 below it; a louder sound
 * goes down to it.
 */
const LOUDNESS = -28;

/**
 * Shortest time from one key sound to the next, in milliseconds: a random time in this
 * range for each key. A key nearer to the last key sound has no sound, so fast typing
 * sounds like a fast typist with an irregular rhythm, and not like one long noise.
 */
const KEY_GAP = [45, 100];

/**
 * Time from the press of a key to its release, in milliseconds: a random time in this
 * range for each key. The recording types each key in one step, so the render gives the
 * time. As with a person who types, the next key often goes down before this one comes up.
 */
const KEY_HOLD = [70, 150];

/**
 * Largest change of the pitch of a key, as a share. Each character has its own pitch, as
 * each key of a real keyboard sounds a little different.
 */
const KEY_PITCH = 0.05;

/**
 * The room echo of the recordings, which are close and dry: its time to fade by 60 dB in
 * milliseconds, its impulses per second, its level, and the highest frequency that it
 * keeps in hertz. The sounds of fast typing then blend as in a room.
 */
const ROOM = { decay: 300, density: 2000, level: 0.45, high: 3000 };

/**
 * Keys that have the sound of the space bar: the large keys.
 */
const LARGE_KEYS = [' ', 'Space', '\n', 'Enter'];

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
 * What makes a sound: the mouse button, a key, or the space bar.
 */
export type SoundKind = 'click' | 'key' | 'space';

/**
 * One sound in the video, at the output time `at`: the button or the key goes down
 * (`press`) or comes up (`release`). `rate` changes the speed and the pitch of the take.
 */
export interface SoundCue {
  kind: SoundKind;
  part: 'press' | 'release';
  at: number;
  rate?: number;
}

/**
 * The takes of a sound, as mono samples at SAMPLE_RATE. A Button Sounds recording has
 * takes of the press and of the release; a file or a description gives only presses.
 */
export interface Sound {
  press: Float32Array[];
  release: Float32Array[];
}

export type SoundBank = Record<SoundKind, Sound>;

/**
 * True for the name of a Button Sounds recording, such as `mx-master-3`.
 */
export function isSoundName(source: unknown): source is SoundName {
  return typeof source === 'string' && (SOUND_NAMES as string[]).includes(source);
}

/**
 * The space bar of the keyboard of a Button Sounds recording, such as `hi75-space` for
 * `hi75-soft`, or null.
 */
export function spaceBar(source: SoundSource): SoundName | null {
  if (!isSoundName(source)) return null;
  const name = source.replace(/-[a-z]+$/, '-space');
  return name !== source && isSoundName(name) ? name : null;
}

/**
 * Finds the sounds of a video from its events in output time order. Only a Button Sounds
 * recording has a release; a click from a file or a description is one full sound.
 */
export function planSounds(events: TimedEvent[], sounds: ResolvedOptions['sounds']): SoundCue[] {
  if (!sounds.enabled) return [];
  const cues: SoundCue[] = [];
  const rand = random(2);
  const between = ([low, high]: number[]) => low + (high - low) * rand();
  let nextKey = -Infinity;
  for (const event of events) {
    if (event.type === 'mouseDown' && sounds.click !== false) {
      cues.push({ kind: 'click', part: 'press', at: event.out });
    } else if (event.type === 'mouseUp' && isSoundName(sounds.click)) {
      cues.push({ kind: 'click', part: 'release', at: event.out });
    } else if (event.type === 'key' && sounds.key !== false && event.out >= nextKey) {
      const { key } = event as TimedEvent<KeyEvent>;
      const kind = LARGE_KEYS.includes(key) ? 'space' : 'key';
      const rate = 1 + KEY_PITCH * (2 * random(hash(key.toLowerCase()))() - 1);
      cues.push({ kind, part: 'press', at: event.out, rate });
      nextKey = event.out + between(KEY_GAP);
      const hold = between(KEY_HOLD);
      if (isSoundName(sounds.key)) cues.push({ kind, part: 'release', at: event.out + hold, rate });
    }
  }
  return cues.sort((a, b) => a.at - b.at);
}

/**
 * A number for a text, the same each time.
 */
function hash(text: string): number {
  let value = 0;
  for (const char of text) value = Math.imul(value ^ char.codePointAt(0)!, 0x9e3779b1);
  return value;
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

const peakOf = (samples: Float32Array) =>
  samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

/**
 * Removes the silence before and after a sound. Returns null for silence.
 */
export function trimSound(samples: Float32Array): Float32Array | null {
  const peak = peakOf(samples);
  if (peak < 1e-4) return null;
  const perMs = SAMPLE_RATE / 1000;
  const first = samples.findIndex((value) => Math.abs(value) > 0.05 * peak);
  const last = samples.findLastIndex((value) => Math.abs(value) > 0.01 * peak);
  const from = Math.max(0, first - perMs);
  const sound = samples.slice(from, Math.min(samples.length, last + 10 * perMs));
  const fade = Math.min(sound.length, 5 * perMs);
  for (let i = 0; i < fade; i++) sound[sound.length - 1 - i] *= i / fade;
  return sound;
}

/**
 * The impulse response of the room echo as [offset, gain] pairs: sparse random impulses
 * ("velvet noise") that fade, which costs little to apply.
 */
const roomEcho = (() => {
  const rand = random(3);
  const perMs = SAMPLE_RATE / 1000;
  const step = SAMPLE_RATE / ROOM.density;
  const taps: [number, number][] = [];
  for (let at = 2 * perMs; at < ROOM.decay * perMs; at += step) {
    const offset = Math.floor(at + rand() * step);
    const sign = rand() < 0.5 ? -1 : 1;
    taps.push([offset, sign * Math.exp((-6.9 * offset) / (ROOM.decay * perMs))]);
  }
  const energy = Math.hypot(...taps.map(([, gain]) => gain));
  return taps.map(([offset, gain]): [number, number] => [offset, (ROOM.level * gain) / energy]);
})();

/**
 * A take with the room echo after it. The echo keeps less of the high frequencies, as a
 * room does.
 */
export function addRoom(take: Float32Array): Float32Array {
  const out = new Float32Array(take.length + roomEcho.at(-1)![0]);
  for (const [offset, gain] of roomEcho) {
    for (let i = 0; i < take.length; i++) out[offset + i] += gain * take[i];
  }
  const smooth = 1 - Math.exp((-2 * Math.PI * ROOM.high) / SAMPLE_RATE);
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    low += smooth * (out[i] - low);
    out[i] = low + (take[i] ?? 0);
  }
  return out;
}

/**
 * The two filters of the K-weighting of ITU-R BS.1770 at 48 kHz, which loudness meters
 * use, as [b0, b1, b2, a1, a2].
 */
const K_WEIGHTING = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1, -2, 1, -1.99004745483398, 0.99007225036621],
];

/**
 * Mean square of a take after the K-weighting, over 400 ms or over the full take.
 */
function power(take: Float32Array): number {
  let signal = take;
  for (const [b0, b1, b2, a1, a2] of K_WEIGHTING) {
    const out = new Float32Array(signal.length);
    let [x1, x2, y1, y2] = [0, 0, 0, 0];
    for (let i = 0; i < signal.length; i++) {
      out[i] = b0 * signal[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      [x2, x1, y2, y1] = [x1, signal[i], y1, out[i]];
    }
    signal = out;
  }
  const sum = signal.reduce((total, value) => total + value * value, 0);
  return sum / Math.max(signal.length, 0.4 * SAMPLE_RATE);
}

/**
 * Gives a sound the loudness LOUDNESS, with a peak of 1 at most. The takes keep their
 * levels relative to each other.
 */
export function levelSound(sound: Sound): Sound {
  const takes = [...sound.press, ...sound.release];
  if (!takes.length) return sound;
  const mean = takes.reduce((sum, take) => sum + power(take), 0) / takes.length;
  const loudness = -0.691 + 10 * Math.log10(mean);
  const gain = Math.min(10 ** ((LOUDNESS - loudness) / 20), 1 / Math.max(...takes.map(peakOf)));
  const scale = (list: Float32Array[]) => list.map((take) => take.map((value) => value * gain));
  return { press: scale(sound.press), release: scale(sound.release) };
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * Reads an audio file as mono samples at SAMPLE_RATE: all of it, or its first `seconds`.
 */
async function decode(file: string, ffmpeg: string, seconds?: number): Promise<Float32Array> {
  if (!(await exists(file))) throw new Error(`Cannot read the sound file "${file}".`);
  const limit = seconds ? ['-t', String(seconds)] : [];
  // prettier-ignore
  const { stdout } = await readFfmpeg(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', ...limit, '-i', file, '-map', '0:a:0',
    '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1',
  ]).catch((error: Error) => {
    throw new Error(`Cannot read the sound file "${file}": ${error.message}`);
  });
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  return samples;
}

/**
 * Reads an audio file as one take, without the silence around the sound.
 */
async function readSound(file: string, ffmpeg: string): Promise<Float32Array> {
  const sound = trimSound(await decode(file, ffmpeg, MAX_SOUND));
  if (!sound) throw new Error(`The sound file "${file}" has no sound.`);
  return sound;
}

/**
 * The takes of a Button Sounds recording, with the room echo. Its file has all the takes,
 * at the times that the package gives.
 */
async function readRecording(name: SoundName, ffmpeg: string): Promise<Sound> {
  const file = fileURLToPath(import.meta.resolve(`button-sounds/assets/${name}.mp3`));
  const samples = await decode(file, ffmpeg);
  const perMs = SAMPLE_RATE / 1000;
  const sound: Sound = { press: [], release: [] };
  for (const [id, [start, length]] of Object.entries(SPRITE_DATA[name])) {
    const take = trimSound(samples.slice(start * perMs, (start + length) * perMs));
    if (take) sound[id.startsWith('down') ? 'press' : 'release'].push(addRoom(take));
  }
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
 * The sound of one source. `option` names the source in the errors.
 */
async function loadSound(
  source: SoundSource,
  option: string,
  dir: string,
  ffmpeg: string,
): Promise<Sound> {
  if (typeof source === 'boolean') return { press: [], release: [] };
  if (isSoundName(source)) return levelSound(await readRecording(source, ffmpeg));
  let files: string[];
  if (typeof source === 'string') files = [source];
  else if (Array.isArray(source)) files = source;
  else if (!source.prompt) throw new Error(`The ${option} option needs a file or a prompt.`);
  else files = [await generateSound(dir, source.prompt, option)];
  const press = await Promise.all(files.map((file) => readSound(path.resolve(file), ffmpeg)));
  return levelSound({ press, release: [] });
}

/**
 * Returns the sounds of the clicks, the keys and the space bar: Button Sounds recordings,
 * the files of the options, or sounds that the ElevenLabs API makes from a description
 * and keeps in `dir`. A keyboard of Button Sounds with a space bar recording uses it.
 */
export async function loadSounds(
  dir: string,
  sounds: ResolvedOptions['sounds'],
  ffmpeg: string,
): Promise<SoundBank> {
  const load = (source: SoundSource, option: string) => loadSound(source, option, dir, ffmpeg);
  const space = spaceBar(sounds.key);
  // One after the other: the same description then makes one request.
  const click = await load(sounds.click, 'sounds.click');
  const key = await load(sounds.key, 'sounds.key');
  return { click, key, space: space ? await load(space, 'sounds.key') : key };
}

/**
 * Mixes the sounds into mono samples at SAMPLE_RATE, for a video that shows the output
 * time range from `start` to `end`. Each cue gets one of the takes of its sound, at its
 * rate, and at a level that changes from cue to cue as the force of a hand does.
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
  const last = new Map<Float32Array[], number>();
  for (const cue of cues) {
    // Each cue takes its numbers, also outside the range: a part of the video then
    // sounds the same as in the full video.
    const pick = rand();
    const gain = volume * LEVEL[cue.kind] * (0.7 + 0.3 * rand());
    const takes = bank[cue.kind][cue.part];
    if (!takes.length) continue;
    let index = Math.floor(pick * takes.length);
    if (index === last.get(takes)) index = (index + 1) % takes.length;
    last.set(takes, index);
    const sound = takes[index];
    const rate = cue.rate ?? 1;
    const offset = Math.round((cue.at - start) * perMs);
    const to = Math.min(Math.floor((sound.length - 1) / rate) + 1, mix.length - offset);
    for (let i = Math.max(0, -offset); i < to; i++) {
      const x = i * rate;
      const j = Math.floor(x);
      const value = sound[j] + ((sound[j + 1] ?? sound[j]) - sound[j]) * (x - j);
      mix[offset + i] += value * gain;
    }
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
