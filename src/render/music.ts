import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ResolvedOptions } from './defaults.ts';
import { requestAudio } from './elevenlabs.ts';
import { readFfmpeg } from './encoder.ts';
import type { VoiceCue } from './voice.ts';

/**
 * Directory of the music that the ElevenLabs API makes, in the session directory. A track
 * is made once: a new render with the same description and length uses it again.
 */
export const MUSIC_DIR = 'music';

/**
 * Loudness of the music at volume 1, in LUFS: the loudness of the voice.
 */
const LOUDNESS = -16;

/**
 * Most gain that a quiet track gets, as a factor.
 */
const MAX_GAIN = 10;

/**
 * Length of a track from the ElevenLabs API, in milliseconds: the range of the API, and
 * the step of the length. A small change of the video then needs no new track.
 */
const MIN_LENGTH = 5000;
const MAX_LENGTH = 600_000;
const LENGTH_STEP = 5000;

/**
 * Timing of the music around the voice, in milliseconds: the time to go down before the
 * voice starts, the time to come back after it, and the longest silence between two
 * voices during which the music stays down.
 */
const DUCK_DOWN = 300;
const DUCK_UP = 600;
const DUCK_GAP = 1500;

/**
 * The music of a video: its file, and the gain that gives it the reference loudness.
 */
export interface Music {
  file: string;
  gain: number;
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

const seconds = (ms: number) => (ms / 1000).toFixed(3);

/**
 * Length of the track that the ElevenLabs API makes for a video of `duration`.
 */
export function musicLength(duration: number): number {
  const length = Math.ceil(duration / LENGTH_STEP) * LENGTH_STEP;
  return Math.min(MAX_LENGTH, Math.max(MIN_LENGTH, length));
}

/**
 * Returns the file of the music that the ElevenLabs API makes from a description. The
 * file stays in `dir`.
 */
async function generateMusic(
  dir: string,
  prompt: string,
  model: string | undefined,
  duration: number,
): Promise<string> {
  const length = musicLength(duration);
  const id = createHash('sha1')
    .update(JSON.stringify([prompt, model ?? '', length]))
    .digest('hex')
    .slice(0, 16);
  const file = path.join(dir, `${id}.mp3`);
  if (await exists(file)) return file;
  const body = {
    prompt,
    music_length_ms: length,
    force_instrumental: true,
    ...(model ? { model_id: model } : {}),
  };
  const audio = await requestAudio('music', body, 'music.prompt', 'the music', {
    402: ' Or use music.file with a track of your own.',
  });
  await mkdir(dir, { recursive: true });
  await writeFile(file, audio);
  await writeFile(path.join(dir, `${id}.json`), JSON.stringify({ prompt, model, length }));
  return file;
}

/**
 * Integrated loudness in LUFS of a part of an audio file, or null for silence.
 */
async function loudness(
  ffmpeg: string,
  file: string,
  start: number,
  duration: number,
): Promise<number | null> {
  // prettier-ignore
  const { stderr } = await readFfmpeg(ffmpeg, [
    '-hide_banner', '-nostats', '-ss', seconds(start), '-t', seconds(duration), '-i', file,
    '-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-',
  ]);
  const found = Array.from(stderr.matchAll(/\bI:\s+(-?\d+(?:\.\d+)?) LUFS/g)).at(-1);
  const value = found ? Number(found[1]) : NaN;
  return Number.isFinite(value) && value > -70 ? value : null;
}

/**
 * Returns the music of a video of `duration` milliseconds: the file of the options, or a
 * track that the ElevenLabs API makes from the description. The gain comes from the part
 * of the track that the video uses.
 */
export async function loadMusic(
  dir: string,
  music: ResolvedOptions['music'],
  duration: number,
  ffmpeg: string,
): Promise<Music> {
  let file: string;
  if (music.file) {
    file = path.resolve(music.file);
    if (!(await exists(file))) throw new Error(`Cannot read the music file "${music.file}".`);
  } else if (music.prompt) {
    file = await generateMusic(dir, music.prompt, music.model, duration);
  } else {
    throw new Error('The music option needs music.file or music.prompt.');
  }
  const level = await loudness(ffmpeg, file, music.start, duration).catch((error: Error) => {
    throw new Error(`Cannot read the music file "${file}": ${error.message}`);
  });
  const gain = level === null ? 1 : Math.min(MAX_GAIN, 10 ** ((LOUDNESS - level) / 20));
  return { file, gain };
}

/**
 * The time ranges in which the music is down for the voice: one for each run of voices
 * that are near each other.
 */
export function duckRanges(voice: VoiceCue[]): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (const cue of [...voice].sort((a, b) => a.at - b.at)) {
    const last = ranges.at(-1);
    if (last && cue.at - last.to < DUCK_GAP) last.to = Math.max(last.to, cue.end);
    else ranges.push({ from: cue.at, to: cue.end });
  }
  return ranges;
}

/**
 * An ffmpeg expression that goes from 0 at the time `from` to 1 at the time `to`, in
 * milliseconds of the audio stream. `from` after `to` gives a fall.
 */
function ramp(from: number, to: number): string {
  const offset = from < 0 ? `t+${seconds(-from)}` : `t-${seconds(from)}`;
  return `clip((${offset})/${seconds(to - from)},0,1)`;
}

/**
 * The ffmpeg input and filter chain that give the music stream `[music]`, for a video
 * that shows the output time range from `start` to `end` of a video of `duration`. The
 * music fades at the two ends of the full video, and goes down while the voice speaks.
 * `input` is the index of the music in the inputs of the command.
 */
export function musicTrack(
  music: Music,
  options: ResolvedOptions['music'],
  voice: VoiceCue[],
  duration: number,
  start: number,
  end: number,
  input: number,
): { inputs: string[]; filter: string } {
  const factors = [(music.gain * options.volume).toFixed(4)];
  const fadeIn = options.fadeIn - start;
  const fadeOut = duration - options.fadeOut - start;
  if (options.fadeIn > 0 && fadeIn > 0) factors.push(ramp(-start, fadeIn));
  if (options.fadeOut > 0 && end - start > fadeOut) factors.push(ramp(duration - start, fadeOut));
  const ducks = duckRanges(voice)
    .filter((range) => range.to + DUCK_UP > start && range.from - DUCK_DOWN < end)
    .map(
      (range) =>
        ramp(range.from - DUCK_DOWN - start, range.from - start) +
        '*' +
        ramp(range.to + DUCK_UP - start, range.to - start),
    );
  if (ducks.length && options.duck < 1) {
    factors.push(`(1-${(1 - options.duck).toFixed(3)}*(${ducks.join('+')}))`);
  }
  // Small audio frames make the changes of the volume smooth.
  const volume =
    factors.length > 1
      ? `asetnsamples=n=256,volume=volume='${factors.join('*')}':eval=frame`
      : `volume=${factors[0]}`;
  // A track that starts again has times that go back: the count of the samples gives
  // times that only go up.
  const chain = [
    'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo',
    'asetpts=N/SR/TB',
    ...(start > 0 ? [`atrim=start=${seconds(start)}`, 'asetpts=PTS-STARTPTS'] : []),
    volume,
    'apad',
    `atrim=end=${seconds(end - start)}`,
  ];
  return {
    inputs: [
      ...(options.loop ? ['-stream_loop', '-1'] : []),
      ...(options.start > 0 ? ['-ss', seconds(options.start)] : []),
      ...['-i', music.file],
    ],
    filter: `[${input}:a]${chain.join(',')}[music]`,
  };
}
