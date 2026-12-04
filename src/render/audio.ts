import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath, type AudioTrack } from './encoder.ts';
import { loadMusic, MUSIC_DIR, musicTrack } from './music.ts';
import type { Scene } from './scene.ts';
import { loadSounds, mixSounds, SOUNDS_DIR, wavFile } from './sounds.ts';
import { voiceTrack } from './voice.ts';

/**
 * Highest level of the mix, as a share of full scale: a limiter keeps the voice, the
 * music and the sounds together below it.
 */
const LIMIT = 0.891;

/**
 * One part of the audio: its inputs, and a filter chain that gives the stream `label`.
 */
interface Part {
  inputs: string[];
  filter: string;
  label: string;
}

/**
 * Mixes the parts of the audio into the stream `[audio]`. The voice alone stays as it is.
 */
export function mixTracks(parts: Part[]): AudioTrack | null {
  if (!parts.length) return null;
  if (parts.length === 1 && parts[0].label === '[voice]') return parts[0];
  const labels = parts.map((part) => part.label).join('');
  const mix =
    parts.length > 1 ? `amix=inputs=${parts.length}:normalize=0:dropout_transition=0,` : '';
  return {
    inputs: parts.flatMap((part) => part.inputs),
    filter:
      `${parts.map((part) => part.filter).join(';')};` +
      `${labels}${mix}alimiter=level=false:limit=${LIMIT}:latency=true[audio]`,
    output: '[audio]',
  };
}

/**
 * The audio of a video that shows the output time range from `start` to `end` of a scene:
 * the voice, the music and the sounds of the clicks and the keys. `temp` is a directory
 * for the file of the sounds. Returns null for a video with no sound.
 */
export async function sceneAudio(
  sessionDir: string,
  scene: Scene,
  start: number,
  end: number,
  temp: string,
): Promise<AudioTrack | null> {
  const { options, map } = scene;
  const ffmpeg = ffmpegPath(options);
  const length = ((end - start) / 1000).toFixed(3);
  const parts: Part[] = [];
  const voice = voiceTrack(scene.voice, start, end);
  if (voice) parts.push({ ...voice, label: '[voice]' });
  let input = 1 + (voice ? voice.inputs.length / 2 : 0);
  if (options.music.enabled) {
    const dir = path.join(sessionDir, MUSIC_DIR);
    const music = await loadMusic(dir, options.music, map.duration, ffmpeg);
    const track = musicTrack(music, options.music, scene.voice, map.duration, start, end, input++);
    parts.push({ ...track, label: '[music]' });
  }
  if (scene.sounds.length) {
    const bank = await loadSounds(path.join(sessionDir, SOUNDS_DIR), options.sounds, ffmpeg);
    const file = path.join(temp, 'sounds.wav');
    await writeFile(
      file,
      wavFile(mixSounds(scene.sounds, bank, start, end, options.sounds.volume)),
    );
    parts.push({
      inputs: ['-i', file],
      filter:
        `[${input++}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,` +
        `apad,atrim=end=${length}[sounds]`,
      label: '[sounds]',
    });
  }
  return mixTracks(parts);
}
