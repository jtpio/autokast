import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, mock, test } from 'node:test';
import { mixTracks } from '../../src/render/audio.ts';
import { encoderArgs } from '../../src/render/encoder.ts';
import { render } from '../../src/render/index.ts';
import {
  duckRanges,
  loadMusic,
  MUSIC_DIR,
  musicLength,
  musicTrack,
} from '../../src/render/music.ts';
import { buildScene } from '../../src/render/scene.ts';
import {
  addRoom,
  levelSound,
  loadSounds,
  mixSounds,
  planSounds,
  SAMPLE_RATE,
  SOUNDS_DIR,
  spaceBar,
  trimSound,
  wavFile,
  type SoundBank,
  type SoundCue,
} from '../../src/render/sounds.ts';
import type { TimedEvent } from '../../src/render/timeline.ts';
import { VOICE_KEY } from '../../src/render/voice.ts';
import type { Session } from '../../src/types.ts';
import { createFixture, tone } from './fixture.ts';

let dir: string;
let session: Session;
let track: string;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-audio-'));
  session = await createFixture(path.join(dir, 'session'), { deviceScaleFactor: 1 });
  track = path.join(dir, 'track.wav');
  await writeFile(track, tone(2));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  mock.restoreAll();
  delete process.env[VOICE_KEY];
});

/**
 * Replaces `fetch` with an API that gives a tone, and records the calls.
 */
function fakeApi(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
    [];
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    if (status !== 200) {
      const detail = { message: 'Music API is not available for free users.' };
      return new Response(JSON.stringify({ detail }), { status });
    }
    return new Response(new Uint8Array(tone()));
  });
  return calls;
}

const music = (options: object = {}) =>
  buildScene(session, { music: { file: track, ...options } }).options.music;

const voice = (...times: [number, number][]) =>
  times.map(([at, end]) => ({ clip: { file: 'a.mp3', duration: end - at, words: [] }, at, end }));

test('music and sounds are off by default, and their short forms give options', () => {
  const plain = buildScene(session).options;
  assert.equal(plain.music.enabled, false);
  assert.equal(plain.sounds.enabled, false);
  assert.deepEqual(buildScene(session, { sounds: true }).options.sounds, {
    enabled: true,
    volume: 0.5,
    click: 'mx-master-3',
    key: 'hi75-soft',
  });
  assert.equal(buildScene(session, { sounds: { key: false } }).options.sounds.enabled, true);
  const named = buildScene(session, { sounds: { click: 'rival-3', key: 'keys/a.WAV' } });
  assert.deepEqual(
    [named.options.sounds.click, named.options.sounds.key],
    ['rival-3', 'keys/a.WAV'],
  );
  assert.throws(
    () => buildScene(session, { sounds: { key: 'halo-sotf' } }),
    /Unknown sounds\.key "halo-sotf"\. Use an audio file or one of: .*halo-soft/,
  );

  const file = buildScene(session, { music: 'tracks/calm.MP3' }).options.music;
  assert.deepEqual([file.enabled, file.file, file.prompt], [true, 'tracks/calm.MP3', undefined]);
  const prompt = buildScene(session, { music: 'calm piano' }).options.music;
  assert.deepEqual([prompt.enabled, prompt.file, prompt.prompt], [true, undefined, 'calm piano']);
  assert.equal(
    buildScene(session, { music: { file: track, enabled: false } }).options.music.enabled,
    false,
  );
});

test('an option of the render changes the music and the sounds of the script', () => {
  const script = { ...session, render: { music: 'calm.mp3', sounds: { click: 'click.wav' } } };
  const quiet = buildScene(script, { music: { volume: 0.2 }, sounds: { volume: 3 } }).options;
  assert.deepEqual([quiet.music.file, quiet.music.volume], ['calm.mp3', 0.2]);
  assert.deepEqual([quiet.sounds.click, quiet.sounds.volume], ['click.wav', 1]);
  const other = buildScene(script, { music: 'slow jazz', sounds: false }).options;
  assert.deepEqual([other.music.file, other.music.prompt], [undefined, 'slow jazz']);
  assert.equal(other.sounds.enabled, false);
});

test('the music from a description has the length of the video, in steps', () => {
  assert.equal(musicLength(800), 5000);
  assert.equal(musicLength(28_600), 30_000);
  assert.equal(musicLength(30_000), 30_000);
  assert.equal(musicLength(900_000), 600_000);
});

test('the music is down while the voice speaks, with one range for near voices', () => {
  assert.deepEqual(duckRanges(voice([5600, 7000], [3000, 5000], [12000, 13000])), [
    { from: 3000, to: 7000 },
    { from: 12000, to: 13000 },
  ]);
});

test('the music track has the fades of the video and follows the voice', () => {
  const cues = voice([3000, 5000], [12000, 13000]);
  const whole = musicTrack({ file: 'a.mp3', gain: 0.8 }, music(), cues, 16000, 0, 16000, 3);
  assert.deepEqual(whole.inputs, ['-stream_loop', '-1', '-i', 'a.mp3']);
  assert.match(whole.filter, /^\[3:a\]aformat=[^,]+,asetpts=N\/SR\/TB,asetnsamples/);
  assert.match(whole.filter, /volume='0\.4000\*clip\(\(t-0\.000\)\/0\.500,0,1\)/, 'fade in');
  assert.match(whole.filter, /\*clip\(\(t-16\.000\)\/-1\.500,0,1\)/, 'fade out');
  assert.match(
    whole.filter,
    /\*\(1-0\.750\*\(clip\(\(t-2\.700\)\/0\.300,0,1\)\*clip\(\(t-5\.600\)\/-0\.600,0,1\)\+clip/,
  );
  assert.match(whole.filter, /':eval=frame,apad,atrim=end=16\.000\[music\]$/);

  const part = musicTrack({ file: 'a.mp3', gain: 1 }, music(), cues, 16000, 4000, 9000, 1);
  assert.match(part.filter, /atrim=start=4\.000,asetpts=PTS-STARTPTS/);
  assert.match(part.filter, /volume='0\.5000\*\(1-0\.750\*\(clip\(\(t\+1\.300\)\/0\.300,0,1\)/);
  assert.doesNotMatch(part.filter, /12\.000|16\.000/, 'no fade and no voice out of the range');
  assert.match(part.filter, /atrim=end=5\.000\[music\]$/);

  const options = music({ loop: false, start: 1500, fadeIn: 0, fadeOut: 0, volume: 1 });
  const plain = musicTrack({ file: 'a.mp3', gain: 0.5 }, options, [], 16000, 0, 16000, 1);
  assert.deepEqual(plain.inputs, ['-ss', '1.500', '-i', 'a.mp3']);
  assert.match(plain.filter, /,volume=0\.5000,apad,/);
  const loud = musicTrack(
    { file: 'a.mp3', gain: 1 },
    music({ duck: 1 }),
    cues,
    16000,
    4000,
    9000,
    1,
  );
  assert.match(loud.filter, /,volume=0\.5000,apad,/, 'a duck of 1 does not change the music');
});

test('the music of a file gets the gain to the reference loudness', async () => {
  const loaded = await loadMusic(path.join(dir, 'none'), music(), 5000, 'ffmpeg');
  assert.equal(loaded.file, track);
  assert.ok(loaded.gain > 0.6 && loaded.gain < 1.6, `gain of ${loaded.gain}`);
  await assert.rejects(
    loadMusic(dir, music({ file: 'missing.mp3' }), 5000, 'ffmpeg'),
    /Cannot read the music file "missing\.mp3"\./,
  );
  await assert.rejects(
    loadMusic(dir, { ...music(), file: undefined }, 5000, 'ffmpeg'),
    /needs music\.file or music\.prompt/,
  );
});

test('the music of a description comes from the API one time', async () => {
  const target = path.join(dir, 'made');
  const options = buildScene(session, { music: 'calm piano' }).options.music;
  await assert.rejects(
    loadMusic(target, options, 12_000, 'ffmpeg'),
    /The music\.prompt option needs an ElevenLabs API key/,
  );
  process.env[VOICE_KEY] = 'secret';
  const calls = fakeApi();
  const made = await loadMusic(target, options, 12_000, 'ffmpeg');
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128');
  assert.equal(calls[0].headers['xi-api-key'], 'secret');
  assert.deepEqual(calls[0].body, {
    prompt: 'calm piano',
    music_length_ms: 15_000,
    force_instrumental: true,
  });
  assert.equal(path.dirname(made.file), target);
  assert.deepEqual((await readdir(target)).map((name) => path.extname(name)).sort(), [
    '.json',
    '.mp3',
  ]);

  delete process.env[VOICE_KEY];
  const again = await loadMusic(target, options, 14_000, 'ffmpeg');
  assert.equal(calls.length, 1, 'no call and no key for a track that exists');
  assert.equal(again.file, made.file);

  process.env[VOICE_KEY] = 'secret';
  await loadMusic(target, { ...options, model: 'music_v2' }, 12_000, 'ffmpeg');
  assert.equal(calls.length, 2, 'another model is another track');
  assert.equal(calls[1].body.model_id, 'music_v2');
});

test('an error of the music API names the music file option', async () => {
  process.env[VOICE_KEY] = 'secret';
  fakeApi(402);
  const options = buildScene(session, { music: 'calm piano' }).options.music;
  await assert.rejects(
    loadMusic(path.join(dir, 'failed'), options, 5000, 'ffmpeg'),
    /did not give the music \(status 402\): Music API is not available for free users\. Or use music\.file/,
  );
});

test('each click and key of the video has a sound', () => {
  const event = (type: string, out: number, more: object = {}) =>
    ({ type, t: out, out, ...more }) as TimedEvent;
  const key = (out: number, char = 'a') => event('key', out, { kind: 'text', key: char });
  const events = [
    event('mouseDown', 1000, { x: 0, y: 0, button: 'left' }),
    event('mouseUp', 1080, { x: 0, y: 0, button: 'left' }),
    key(2000),
    key(2030),
    key(2100, ' '),
    key(2400, 'A'),
    event('zoom', 3000),
  ];
  const sounds = buildScene(session, { sounds: true }).options.sounds;
  const cues = planSounds(events, sounds);
  assert.deepEqual(cues.slice(0, 2), [
    { kind: 'click', part: 'press', at: 1000 },
    { kind: 'click', part: 'release', at: 1080 },
  ]);
  const presses = cues.filter((cue) => cue.kind !== 'click' && cue.part === 'press');
  assert.deepEqual(
    presses.map((cue) => [cue.kind, cue.at]),
    [
      ['key', 2000],
      ['space', 2100],
      ['key', 2400],
    ],
    'a key near the last key sound has no sound',
  );
  for (const press of presses) {
    const release = cues.find((cue) => cue.part === 'release' && cue.kind === press.kind)!;
    const hold = cues.filter((cue) => cue.kind === press.kind && cue.part === 'release');
    assert.ok(hold.some((cue) => cue.at - press.at >= 70 && cue.at - press.at <= 150));
    assert.equal(release.rate, press.rate);
    assert.ok(Math.abs(press.rate! - 1) <= 0.05);
  }
  assert.equal(presses[0].rate, presses[2].rate, 'a character has its pitch');
  assert.notEqual(presses[0].rate, presses[1].rate);
  assert.deepEqual(planSounds(events, sounds), cues, 'the same each time');
  const own = planSounds(events, { ...sounds, click: 'click.wav', key: false });
  assert.deepEqual(
    own,
    [{ kind: 'click', part: 'press', at: 1000 }],
    'a click from a file is one sound',
  );
  const keys = planSounds(events, { ...sounds, click: false, key: 'key.wav' });
  assert.deepEqual(
    keys.map((cue) => cue.part),
    ['press', 'press', 'press'],
  );
  assert.deepEqual(planSounds(events, { ...sounds, enabled: false }), []);

  const scene = buildScene(session, { sounds: true });
  const clicks = session.events.filter((e) => e.type === 'mouseDown').length;
  const pressesOf = (kind: SoundCue['kind']) =>
    scene.sounds.filter((cue) => cue.kind === kind && cue.part === 'press');
  assert.equal(pressesOf('click').length, clicks);
  assert.ok(pressesOf('key').length);
  assert.deepEqual(buildScene(session).sounds, []);
});

test('the default sounds are Button Sounds recordings, with a space bar', async () => {
  const peak = (sound: Float32Array) =>
    sound.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  // The recordings are in a package: they need no key and no network.
  mock.method(globalThis, 'fetch', async () => assert.fail('a request'));
  const sounds = buildScene(session, { sounds: true }).options.sounds;
  const bank = await loadSounds(path.join(dir, 'none'), sounds, 'ffmpeg');
  const counts = Object.values(bank).map((sound) => [sound.press.length, sound.release.length]);
  assert.deepEqual(counts, [
    [4, 4],
    [7, 7],
    [6, 6],
  ]);
  for (const take of Object.values(bank).flatMap((sound) => [...sound.press, ...sound.release])) {
    assert.ok(take.length > 0.3 * SAMPLE_RATE && take.length < 0.4 * SAMPLE_RATE);
    assert.ok(peak(take) > 0.05 && peak(take) <= 1);
  }
  assert.notDeepEqual(bank.key.press[0], bank.key.press[1]);
  assert.notDeepEqual(bank.space.press[0], bank.key.press[0]);

  const own = await loadSounds(path.join(dir, 'none'), { ...sounds, key: false }, 'ffmpeg');
  assert.deepEqual(own.key, { press: [], release: [] });
  assert.equal(own.space, own.key);
  assert.deepEqual(
    ['halo-soft', 'asus-kbd-hard', 'halo-space', 'rival-3', 'key.wav', true].map(spaceBar),
    ['halo-space', 'asus-kbd-space', null, null, null, null],
  );
});

test('a recording gets a room echo that fades', () => {
  const take = Float32Array.of(1, -1);
  const room = addRoom(take);
  assert.ok(room.length > 0.29 * SAMPLE_RATE && room.length < 0.31 * SAMPLE_RATE);
  assert.ok(Math.abs(room[0] - 1) < 0.1, 'the take comes first');
  const level = (from: number, to: number) =>
    Math.max(...room.slice(from * SAMPLE_RATE, to * SAMPLE_RATE).map(Math.abs));
  assert.ok(level(0.01, 0.05) > 0.01);
  assert.ok(level(0.25, 0.3) < level(0.01, 0.05) / 20);
});

test('each sound has the same loudness, with a peak of 1 at most', () => {
  const peak = (sound: Float32Array) =>
    sound.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const take = (level: number) =>
    Float32Array.from({ length: 0.02 * SAMPLE_RATE }, (_, i) => level * Math.sin(i / 5));
  const loud = levelSound({ press: [take(0.8)], release: [take(0.4)] });
  const soft = levelSound({ press: [take(0.08)], release: [take(0.04)] });
  assert.ok(Math.abs(peak(loud.press[0]) - peak(soft.press[0])) < 1e-3);
  assert.ok(Math.abs(peak(loud.release[0]) / peak(loud.press[0]) - 0.5) < 1e-3);
  const click = levelSound({ press: [Float32Array.of(0, 0.5, 0)], release: [] });
  assert.ok(Math.abs(peak(click.press[0]) - 1) < 1e-6);
});

test('a sound from a file loses the silence around it', () => {
  const samples = new Float32Array(SAMPLE_RATE);
  for (let i = 4800; i < 5280; i++) samples[i] = 0.5 * Math.sin(i / 3);
  const sound = trimSound(samples)!;
  assert.ok(sound.length >= 480 && sound.length < 480 + 0.02 * SAMPLE_RATE);
  assert.ok(Math.abs(Math.max(...sound) - 0.5) < 0.01, 'the level stays');
  assert.equal(trimSound(new Float32Array(100)), null);
});

test('the mix has each sound at its time, also for a part of the video', () => {
  const key = { press: [Float32Array.of(1, 0)], release: [] };
  const bank: SoundBank = {
    click: { press: [Float32Array.of(1, 1), Float32Array.of(-1, -1)], release: [] },
    key,
    space: key,
  };
  const cues: SoundCue[] = [
    { kind: 'click', part: 'press', at: 100 },
    { kind: 'click', part: 'release', at: 150 },
    { kind: 'click', part: 'press', at: 200 },
    { kind: 'key', part: 'press', at: 500, rate: 0.5 },
    { kind: 'key', part: 'press', at: 999.99 },
  ];
  const mix = mixSounds(cues, bank, 0, 1000, 0.5);
  assert.equal(mix.length, SAMPLE_RATE);
  const at = (ms: number) => mix[(ms * SAMPLE_RATE) / 1000];
  assert.ok(Math.abs(at(100)) >= 0.35 && Math.abs(at(100)) <= 0.5, `level of ${at(100)}`);
  assert.equal(at(100.5), 0);
  assert.ok(at(100) * at(200) < 0, 'two clicks in sequence have different sounds');
  const slow = Array.from(mix.slice(0.5 * SAMPLE_RATE, 0.5 * SAMPLE_RATE + 3));
  assert.deepEqual([slow[1] / slow[0], slow[2]], [0.5, 0], 'a lower rate makes a take longer');
  assert.equal(mix.filter((value) => value !== 0).length, 6, 'a sound stops at the end');

  const part = mixSounds(cues, bank, 150, 400, 0.5);
  assert.deepEqual(part, mix.slice(0.15 * SAMPLE_RATE, 0.4 * SAMPLE_RATE));
  const file = wavFile(part);
  assert.equal(file.length, 44 + part.length * 2);
  assert.equal(file.readUInt32LE(24), SAMPLE_RATE);
});

test('the sounds come from files, or from the API one time', async () => {
  const target = path.join(dir, SOUNDS_DIR);
  const sounds = buildScene(session, { sounds: true }).options.sounds;
  const files = await loadSounds(
    target,
    { ...sounds, click: [track, track], key: false },
    'ffmpeg',
  );
  const count = (bank: SoundBank) => [bank.click.press.length, bank.key.press.length];
  assert.deepEqual(count(files), [2, 0]);
  assert.deepEqual(files.click.release, []);
  assert.ok(files.click.press[0].length > SAMPLE_RATE);
  await assert.rejects(
    loadSounds(target, { ...sounds, key: 'missing.wav' }, 'ffmpeg'),
    /Cannot read the sound file ".*missing\.wav"\./,
  );

  process.env[VOICE_KEY] = 'secret';
  const calls = fakeApi();
  const made = { ...sounds, click: { prompt: 'soft click' }, key: { prompt: 'soft click' } };
  const bank = await loadSounds(target, made, 'ffmpeg');
  assert.equal(calls.length, 1, 'the same description is one sound');
  assert.match(calls[0].url, /\/v1\/sound-generation\?output_format=mp3_44100_128$/);
  assert.deepEqual(calls[0].body, { text: 'soft click', duration_seconds: 0.5 });
  assert.deepEqual(count(bank), [1, 1]);
  await loadSounds(target, made, 'ffmpeg');
  assert.equal(calls.length, 1);
});

test('the mix of the audio has a limiter, and the voice alone stays as it is', () => {
  const part = (name: string, input: number) => ({
    inputs: ['-i', `${name}.wav`],
    filter: `[${input}:a]anull[${name}]`,
    label: `[${name}]`,
  });
  assert.equal(mixTracks([]), null);
  const alone = mixTracks([part('voice', 1)])!;
  assert.equal(alone.output, undefined);
  const mixed = mixTracks([part('voice', 1), part('music', 2), part('sounds', 3)])!;
  assert.deepEqual(mixed.inputs, ['-i', 'voice.wav', '-i', 'music.wav', '-i', 'sounds.wav']);
  assert.match(
    mixed.filter,
    /\[sounds\];\[voice\]\[music\]\[sounds\]amix=inputs=3:normalize=0[^,]*,alimiter=[^,]*\[audio\]$/,
  );
  const one = mixTracks([part('music', 1)])!;
  assert.match(one.filter, /\[music\];\[music\]alimiter=[^,]*\[audio\]$/);

  const encode = { quality: 'draft', pixelFormat: 'yuv420p' } as const;
  const args = encoderArgs('mp4', { width: 320, height: 180 }, 10, encode, 'out.mp4', mixed);
  assert.equal(args[args.lastIndexOf('-map') + 1], '[audio]');
  const voiced = encoderArgs('mp4', { width: 320, height: 180 }, 10, encode, 'out.mp4', alone);
  assert.equal(voiced[voiced.lastIndexOf('-map') + 1], '[voice]');
});

test('a render with music and sounds has an audio stream of the length of the video', async () => {
  const probe = (file: string, ...args: string[]) =>
    execFileSync('ffprobe', ['-v', 'error', ...args, '-of', 'csv=p=0', file])
      .toString()
      .trim()
      .split('\n')
      .map((line) => line.split(','));
  const streams = (file: string) => probe(file, '-show_entries', 'stream=codec_name,duration');
  const source = path.join(dir, 'session');
  const options = { size: { width: 320, height: 180 }, fps: 10, range: { end: 3000 } };
  const sound = { music: track, sounds: true };

  const mp4 = await render(source, { ...options, ...sound, output: path.join(dir, 'sound.mp4') });
  assert.deepEqual(mp4.warnings, []);
  const [video, audio] = streams(mp4.output);
  assert.deepEqual([video[0], audio[0]], ['h264', 'aac']);
  assert.ok(Math.abs(Number(audio[1]) - 3) < 0.15, `audio of ${audio[1]} s`);
  const level = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', mp4.output, '-af', 'volumedetect', '-f', 'null', '-'],
    { encoding: 'utf8' },
  ).stderr;
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(level)?.[1]);
  assert.ok(mean > -40 && mean < -10, `mean volume of ${mean} dB`);
  assert.deepEqual(await readdir(source).then((names) => names.includes(MUSIC_DIR)), false);

  const clicks = await render(source, {
    ...options,
    sounds: true,
    range: { start: 1000, end: 3000 },
    output: path.join(dir, 'clicks.webm'),
  });
  assert.deepEqual(
    streams(clicks.output).map((stream) => stream[0]),
    ['vp9', 'opus'],
  );

  const gif = await render(source, { ...options, ...sound, output: path.join(dir, 'sound.gif') });
  assert.ok(
    gif.warnings.includes('A GIF has no sound: the music and the sounds are not in this file.'),
  );
});
