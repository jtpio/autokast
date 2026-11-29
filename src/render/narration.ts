import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from '../types.ts';
import { runFfmpeg } from './encoder.ts';
import { spokenText, VOICE_KEY, type Speech, type SpeechClip } from './voice.ts';

/**
 * File in the voice directory with the clips of a voice file. The clips are made once: a
 * new recording or render with the same voice file and the same captions uses them again.
 */
export const NARRATION_FILE = 'narration.json';

const API = 'https://api.elevenlabs.io/v1/forced-alignment';

/**
 * Sound that a clip keeps before and after its words, and the length of its fades, in
 * milliseconds.
 */
const PAD = 120;
const FADE = 15;

/**
 * Loudness of the voice in LUFS, a common level for a video on the web.
 */
const LOUDNESS = -16;

/**
 * A line with a mean loss above this does not agree with the audio. Speech that agrees
 * with its text has a loss of about 0.4 to 0.6, and other speech a loss above 1.1.
 */
const LOSS_LIMIT = 0.9;

/**
 * One word of the text in the audio, from the forced alignment. Times are seconds.
 */
export interface AlignedWord {
  text: string;
  start: number;
  end: number;
  loss: number;
}

/**
 * The part of the audio that says one line. `from` and `to` are milliseconds in the
 * audio, and the times of `words` are milliseconds from `from`.
 */
export interface LineCut {
  from: number;
  to: number;
  words: SpeechClip['words'];
  loss: number;
}

interface NarrationLine {
  text: string;
  file: string;
  duration: number;
  words: SpeechClip['words'];
  loss: number;
}

interface Narration {
  /**
   * Hash of the voice file.
   */
  source: string;
  lines: NarrationLine[];
}

/**
 * The lines that a person reads for the voice of a session: the spoken text of each
 * caption, in the sequence of the video.
 */
export function narrationLines(session: Session): string[] {
  return session.events
    .filter((event) => event.type === 'caption')
    .sort((a, b) => a.t - b.t)
    .map((event) => spokenText(event.text))
    .filter(Boolean);
}

/**
 * The lines of the clips that an earlier alignment saved in `dir`, if there is one.
 */
export async function savedLines(dir: string): Promise<string[] | undefined> {
  const saved = await readFile(path.join(dir, NARRATION_FILE), 'utf8').then(JSON.parse, () => null);
  return (saved as Narration | null)?.lines.map((line) => line.text);
}

/**
 * Finds the part of the audio for each line, from the words of all the lines in
 * sequence. A part has some sound around its words, but none of the line before or
 * after it.
 */
export function cutLines(lines: string[], words: AlignedWord[]): LineCut[] {
  let first = 0;
  const parts = lines.map((line) => {
    const count = line.split(' ').length;
    const part = words.slice(first, first + count);
    first += count;
    return part;
  });
  return parts.map((part, i) => {
    const start = part[0].start * 1000;
    const end = part[part.length - 1].end * 1000;
    const before = i > 0 ? (start - parts[i - 1].at(-1)!.end * 1000) / 2 : start;
    const after = i < parts.length - 1 ? (parts[i + 1][0].start * 1000 - end) / 2 : PAD;
    const from = start - Math.max(0, Math.min(PAD, before));
    const to = end + Math.max(0, Math.min(PAD, after));
    return {
      from,
      to,
      words: part.map((word) => ({ start: word.start * 1000 - from, end: word.end * 1000 - from })),
      loss: part.reduce((sum, word) => sum + word.loss, 0) / part.length,
    };
  });
}

/**
 * Asks ElevenLabs where each word of `text` is in the audio.
 */
async function alignWords(audio: Buffer, name: string, text: string): Promise<AlignedWord[]> {
  const key = process.env[VOICE_KEY];
  if (!key) {
    throw new Error(
      `The voice.file option needs an ElevenLabs API key: set the ${VOICE_KEY} environment variable.`,
    );
  }
  const body = new FormData();
  body.append('file', new Blob([new Uint8Array(audio)]), name);
  body.append('text', text);
  let response: Response;
  try {
    response = await fetch(API, { method: 'POST', headers: { 'xi-api-key': key }, body });
  } catch (error) {
    const cause = error instanceof Error ? ((error.cause as Error)?.message ?? error.message) : '';
    throw new Error(`The voice file needs the ElevenLabs API, and the request failed: ${cause}`);
  }
  const data = (await response.json().catch(() => null)) as {
    words?: AlignedWord[];
    detail?: { message?: string } | string;
  } | null;
  if (!response.ok || !data?.words) {
    const detail = typeof data?.detail === 'string' ? data.detail : data?.detail?.message;
    throw new Error(
      `ElevenLabs did not find the captions in the voice file (status ${response.status})` +
        (detail ? `: ${detail}` : '.'),
    );
  }
  // The API also gives the spaces between the words.
  return data.words.filter((word) => word.text.trim());
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * Makes the clips of the lines from the voice file: finds the lines in the audio, gives
 * the full recording one loudness, and saves one clip for each line.
 */
async function makeClips(
  dir: string,
  file: string,
  audio: Buffer,
  source: string,
  lines: string[],
  ffmpeg: string,
): Promise<Narration> {
  const words = await alignWords(audio, path.basename(file), lines.join(' '));
  const expected = lines.reduce((sum, line) => sum + line.split(' ').length, 0);
  if (words.length !== expected) {
    throw new Error(
      `ElevenLabs gave the times of ${words.length} words, but the captions have ${expected} words.`,
    );
  }
  await mkdir(dir, { recursive: true });
  const level = path.join(dir, `${source}.wav`);
  const quiet = ['-hide_banner', '-loglevel', 'error', '-y'];
  const loudness = `loudnorm=I=${LOUDNESS}:TP=-1.5:LRA=11`;
  try {
    await runFfmpeg(ffmpeg, [
      ...quiet,
      ...['-i', file, '-af', loudness],
      ...['-ac', '1', '-ar', '48000', level],
    ]);
    const narration: Narration = { source, lines: [] };
    for (const [i, cut] of cutLines(lines, words).entries()) {
      const name = `${source}-${i + 1}.mp3`;
      const duration = cut.to - cut.from;
      const fade = (FADE / 1000).toFixed(3);
      const fadeOut = (Math.max(0, duration - FADE) / 1000).toFixed(3);
      await runFfmpeg(ffmpeg, [
        ...quiet,
        ...['-ss', (cut.from / 1000).toFixed(3), '-t', (duration / 1000).toFixed(3), '-i', level],
        ...['-af', `afade=t=in:d=${fade},afade=t=out:st=${fadeOut}:d=${fade}`],
        ...['-ar', '44100', '-b:a', '128k', path.join(dir, name)],
      ]);
      narration.lines.push({
        text: lines[i],
        file: name,
        duration,
        words: cut.words,
        loss: cut.loss,
      });
    }
    return narration;
  } finally {
    await rm(level, { force: true });
  }
}

/**
 * Returns the speech clips of `lines` from a voice file: a recording of a person who
 * reads the lines in sequence. The ElevenLabs API finds the words in the audio, which
 * needs the `ELEVENLABS_API_KEY` environment variable. The clips stay in `dir`: when the
 * voice file and the lines are the same as before, there is no request. A warning names
 * each line that the audio does not say.
 */
export async function loadNarration(
  dir: string,
  file: string,
  lines: string[],
  ffmpeg: string,
): Promise<{ speech: Speech; warnings: string[] }> {
  if (!lines.length) return { speech: new Map(), warnings: [] };
  const manifest = path.join(dir, NARRATION_FILE);
  const audio = await readFile(file).catch(() => null);
  const source = audio && createHash('sha1').update(audio).digest('hex').slice(0, 16);
  const saved = (await readFile(manifest, 'utf8').then(JSON.parse, () => null)) as Narration | null;
  // Without the voice file, the clips of the same lines are still good.
  const current =
    saved !== null &&
    (!source || saved.source === source) &&
    saved.lines.length === lines.length &&
    saved.lines.every((line, i) => line.text === lines[i]) &&
    (await Promise.all(saved.lines.map((line) => exists(path.join(dir, line.file))))).every(
      Boolean,
    );
  let narration = saved;
  if (!narration || !current) {
    if (!audio || !source) throw new Error(`Cannot read the voice file "${file}".`);
    for (const line of saved?.lines ?? []) await rm(path.join(dir, line.file), { force: true });
    narration = await makeClips(dir, file, audio, source, lines, ffmpeg);
    await writeFile(manifest, JSON.stringify(narration));
  }
  const speech = new Map<string, SpeechClip[]>();
  const warnings: string[] = [];
  narration.lines.forEach((line, i) => {
    const clip = { file: path.join(dir, line.file), duration: line.duration, words: line.words };
    speech.set(line.text, [...(speech.get(line.text) ?? []), clip]);
    if (line.loss > LOSS_LIMIT) {
      warnings.push(
        `The voice file does not agree with line ${i + 1}, "${line.text}". Record the voice ` +
          `again with this text, or change the caption.`,
      );
    }
  });
  return { speech, warnings };
}
