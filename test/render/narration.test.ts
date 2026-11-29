import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, mock, test } from 'node:test';
import { render } from '../../src/render/index.ts';
import {
  cutLines,
  loadNarration,
  NARRATION_FILE,
  narrationLines,
} from '../../src/render/narration.ts';
import { buildScene } from '../../src/render/scene.ts';
import type { TimedEvent } from '../../src/render/timeline.ts';
import {
  planVoice,
  VOICE_DIR,
  VOICE_KEY,
  type Speech,
  type SpeechClip,
} from '../../src/render/voice.ts';
import { saveSession } from '../../src/session.ts';
import type { CaptionEvent, Session } from '../../src/types.ts';
import { createFixture, tone } from './fixture.ts';

let dir: string;
let session: Session;
let audio: string;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-narration-'));
  session = await createFixture(path.join(dir, 'session'), { deviceScaleFactor: 1 });
  audio = path.join(dir, 'voice.wav');
  await writeFile(audio, tone(12));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  mock.restoreAll();
  delete process.env[VOICE_KEY];
});

const caption = (out: number, text: string): TimedEvent<CaptionEvent> => ({
  type: 'caption',
  t: out,
  out,
  duration: 3000,
  text,
});

/**
 * Replaces `fetch` with a forced alignment that finds a word of 0.3 s each 0.4 s, from
 * 0.2 s, and records the calls. `loss` gives the loss of a word.
 */
function fakeApi(loss: (word: string) => number = () => 0.4, status = 200) {
  const calls: { url: string; key: string; text: string; size: number }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = init.body as FormData;
    const text = String(body.get('text'));
    calls.push({
      url,
      key: (init.headers as Record<string, string>)['xi-api-key'],
      text,
      size: (body.get('file') as File).size,
    });
    if (status !== 200) {
      return new Response(JSON.stringify({ detail: { message: 'No permission.' } }), { status });
    }
    const words = text.split(' ').flatMap((word, i) => {
      const start = 0.2 + i * 0.4;
      const space = { text: ' ', start: start + 0.3, end: start + 0.4, loss: 0 };
      return [{ text: word, start, end: start + 0.3, loss: loss(word) }, space];
    });
    return new Response(JSON.stringify({ words: words.slice(0, -1), loss: 0.4 }));
  });
  return calls;
}

const clipsOf = (speech: Speech, text: string) => speech.get(text) as SpeechClip[];

test('the lines to read are the spoken captions, in the sequence of the video', () => {
  const events: Session['events'] = [
    { type: 'caption', t: 3000, duration: 1000, text: 'Then **this**' },
    { type: 'marker', t: 500, label: 'start' },
    { type: 'caption', t: 1000, duration: 1000, text: 'First  that' },
    { type: 'caption', t: 5000, duration: 1000, text: '**' },
  ];
  assert.deepEqual(narrationLines({ ...session, events }), ['First that', 'Then this']);
});

test('each line gets its part of the audio, with some sound around its words', () => {
  const word = (text: string, start: number, end: number, loss: number) => ({
    text,
    start,
    end,
    loss,
  });
  const [first, second] = cutLines(
    ['One two', 'Three'],
    [word('One', 0.05, 0.4, 0.2), word('two', 0.5, 0.9, 0.6), word('Three', 1.1, 1.6, 1)],
  );
  assert.equal(first.from, 0, 'the audio has no sound before its start');
  assert.equal(first.to, 1000, 'half of the pause to the next line');
  assert.deepEqual(first.words, [
    { start: 50, end: 400 },
    { start: 500, end: 900 },
  ]);
  assert.ok(Math.abs(first.loss - 0.4) < 1e-9);
  assert.equal(second.from, 1000);
  assert.equal(second.to, 1720);
  assert.deepEqual(second.words, [{ start: 100, end: 600 }]);
  assert.equal(second.loss, 1);
});

test('a voice file gives one clip for each line, one time', async () => {
  const target = path.join(dir, 'clips');
  const lines = ['One two', 'Three', 'One two'];
  await assert.rejects(
    loadNarration(target, audio, lines, 'ffmpeg'),
    /voice\.file option needs an ElevenLabs API key: set the ELEVENLABS_API_KEY/,
  );
  process.env[VOICE_KEY] = 'secret';
  const calls = fakeApi();
  const { speech, warnings } = await loadNarration(target, audio, lines, 'ffmpeg');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/forced-alignment');
  assert.equal(calls[0].key, 'secret');
  assert.equal(calls[0].text, 'One two Three One two');
  assert.equal(calls[0].size, tone(12).length);
  assert.deepEqual(warnings, []);
  assert.deepEqual([...speech.keys()], ['One two', 'Three']);
  const [first, again] = clipsOf(speech, 'One two');
  assert.notEqual(first.file, again.file, 'a text that occurs two times has two clips');
  assert.ok(Math.abs(first.duration - 870) < 1e-6, 'two words, a pad and half of a pause');
  assert.deepEqual(
    first.words.map((word) => Math.round(word.start)),
    [120, 520],
  );
  const probe = execFileSync('ffprobe', [
    ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0'],
    first.file,
  ]);
  assert.ok(Math.abs(Number(probe.toString()) - 0.87) < 0.1, `a clip of ${probe} s`);
  const files = (await readdir(target)).sort();
  assert.equal(files.length, 4, 'three clips and the list of the clips');
  assert.ok(files.includes(NARRATION_FILE));

  delete process.env[VOICE_KEY];
  const same = await loadNarration(target, audio, lines, 'ffmpeg');
  assert.equal(calls.length, 1, 'no request and no key for the same file and lines');
  assert.deepEqual(same.speech, speech);
  const moved = await loadNarration(target, path.join(dir, 'moved.wav'), lines, 'ffmpeg');
  assert.deepEqual(moved.speech, speech, 'the clips are enough without the voice file');

  process.env[VOICE_KEY] = 'secret';
  const other = await loadNarration(target, audio, ['One two', 'Four'], 'ffmpeg');
  assert.equal(calls.length, 2, 'other lines are a new request');
  assert.deepEqual([...other.speech.keys()], ['One two', 'Four']);
  assert.equal((await readdir(target)).length, 3, 'the clips of the lines before are removed');
  await assert.rejects(
    loadNarration(target, path.join(dir, 'moved.wav'), lines, 'ffmpeg'),
    /Cannot read the voice file ".*moved\.wav"\.$/,
  );
  assert.deepEqual(await loadNarration(target, audio, [], 'ffmpeg'), {
    speech: new Map(),
    warnings: [],
  });
});

test('a line that the audio does not say gives a warning', async () => {
  process.env[VOICE_KEY] = 'secret';
  fakeApi((word) => (word === 'Three' ? 1.2 : 0.5));
  const { warnings } = await loadNarration(
    path.join(dir, 'loss'),
    audio,
    ['One two', 'Three'],
    'ffmpeg',
  );
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /The voice file does not agree with line 2, "Three"\. Record the voice/,
  );
});

test('an error of the alignment gives its message', async () => {
  process.env[VOICE_KEY] = 'wrong';
  fakeApi(undefined, 401);
  await assert.rejects(
    loadNarration(path.join(dir, 'failed'), audio, ['One'], 'ffmpeg'),
    /ElevenLabs did not find the captions in the voice file \(status 401\): No permission\.$/,
  );
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ words: [] })));
  await assert.rejects(
    loadNarration(path.join(dir, 'failed'), audio, ['One two'], 'ffmpeg'),
    /ElevenLabs gave the times of 0 words, but the captions have 2 words\.$/,
  );
});

test('each caption with the same text gets its own clip of a voice file', () => {
  const clip = (file: string): SpeechClip => ({ file, duration: 1000, words: [] });
  const speech: Speech = new Map([['Run it', [clip('a.mp3'), clip('b.mp3')]]]);
  const captions = [caption(0, 'Run it'), caption(3000, '**Run** it'), caption(6000, 'Run it')];
  const { cues } = planVoice(captions, speech, 9000);
  assert.deepEqual(
    cues.map((cue) => cue?.clip.file),
    ['a.mp3', 'b.mp3', 'b.mp3'],
  );
});

test('a render with a voice file has the voice, and the file turns the voice on', async () => {
  const source = path.join(dir, 'session');
  const voice = { file: audio };
  assert.equal(buildScene(session, { voice }).options.voice.enabled, true);
  assert.equal(
    buildScene(session, { voice: { ...voice, enabled: false } }).options.voice.enabled,
    false,
  );
  assert.equal(buildScene({ ...session, render: { voice } }).options.voice.enabled, true);

  process.env[VOICE_KEY] = 'secret';
  const last = narrationLines(session)[2].split(' ');
  const calls = fakeApi((word) => (last.includes(word) ? 1.2 : 0.4));
  const options = { size: { width: 320, height: 180 }, fps: 10, range: { end: 3000 } };
  const voiced = await render(source, { ...options, voice, output: path.join(dir, 'voiced.mp4') });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, narrationLines(session).join(' '));
  assert.ok(
    voiced.warnings.some((warning) => /does not agree with line 3, "Every number/.test(warning)),
  );
  const codecs = execFileSync('ffprobe', [
    ...['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0'],
    voiced.output,
  ]);
  assert.deepEqual(codecs.toString().trim().split('\n'), ['h264', 'aac']);
  assert.ok((await readdir(path.join(source, VOICE_DIR))).includes(NARRATION_FILE));

  await render(source, { ...options, voice, output: path.join(dir, 'again.mp4') });
  assert.equal(calls.length, 1, 'the clips are made one time');

  // The last caption comes while the voice of the caption before it talks.
  const tight = path.join(dir, 'tight');
  const base = await createFixture(tight, { deviceScaleFactor: 1 });
  const events = base.events.map((event) =>
    event.type === 'caption' && event.t === 9300 ? { ...event, t: 3000 } : event,
  );
  await saveSession(tight, { ...base, events });
  const late = await render(tight, { ...options, voice, output: path.join(dir, 'late.mp4') });
  assert.ok(late.warnings.some((warning) => /starts \d+\.\d s late/.test(warning)));
  assert.match(late.warnings.at(-1)!, /does not have the pace of the voice file: record the/);
});
