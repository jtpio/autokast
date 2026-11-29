import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { record } from '../../src/record/index.ts';
import { toOutputTime } from '../../src/render/index.ts';
import { NARRATION_FILE } from '../../src/render/narration.ts';
import { VOICE_DIR, VOICE_GAP, VOICE_HOLD, VOICE_LEAD } from '../../src/render/voice.ts';
import { saveSession, SESSION_FILE } from '../../src/session.ts';
import type { Cast, Session } from '../../src/types.ts';
import { serve, type TestServer } from './helpers.ts';

const PAGE = `<!doctype html><body style="margin:0"><button id="go">Go</button></body>`;

/**
 * Length of the speech of each line, in milliseconds.
 */
const SPEECH = [1200, 900, 700];

let server: TestServer;
let dir: string;

before(async () => {
  server = await serve({ '/': PAGE });
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-voice-pace-'));
});

after(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

async function run(cast: Cast): Promise<void> {
  await cast.caption('Open the page');
  await cast.caption('Then **wait**');
  await cast.cut(() => cast.page.waitForTimeout(400));
  await cast.wait(300);
  await cast.caption('Open the page');
}

/**
 * Output times of the captions of a session.
 */
function captionTimes(session: Session): number[] {
  return session.events
    .filter((event) => event.type === 'caption')
    .map((event) => toOutputTime(session, event.t));
}

it('needs a recording before it for the captions of a voice file', async () => {
  const options = { sessionDir: path.join(dir, 'new'), render: { voice: { file: 'voice.m4a' } } };
  await assert.rejects(
    record({ url: server.url, ...options }, run),
    /voice\.file option needs the captions of the script, from a recording before this one/,
  );
});

it('gives each caption the time of its speech in a voice file', async () => {
  const sessionDir = path.join(dir, 'paced');
  const options = { url: server.url, sessionDir, pacing: { startDelay: 100, endDelay: 100 } };
  const draft = await record(options, run);
  const before = captionTimes(draft.session);
  assert.ok(before[1] - before[0] < 200, 'without a voice, a caption does not wait');

  // The clips of an alignment: with them, the voice file is not necessary.
  const voiceDir = path.join(sessionDir, VOICE_DIR);
  await mkdir(voiceDir, { recursive: true });
  const texts = ['Open the page', 'Then wait', 'Open the page'];
  const lines = texts.map((text, i) => ({
    text,
    file: `clip-${i}.mp3`,
    duration: SPEECH[i],
    words: [],
    loss: 0.4,
  }));
  for (const line of lines) await writeFile(path.join(voiceDir, line.file), '');
  await writeFile(path.join(voiceDir, NARRATION_FILE), JSON.stringify({ source: 'x', lines }));

  const voice = { file: path.join(dir, 'voice.m4a') };
  const { session } = await record({ ...options, render: { voice } }, run);
  const [first, second, third] = captionTimes(session);
  const pause = VOICE_GAP - 20;
  assert.ok(second - first >= SPEECH[0] + pause, `the second caption waits: ${second - first} ms`);
  assert.ok(second - first < SPEECH[0] + VOICE_GAP + 250, 'and it does not wait too long');
  assert.ok(
    third - second >= SPEECH[1] + pause,
    `a cut is not time of the video: ${third - second} ms`,
  );
  assert.ok(third - second < SPEECH[1] + VOICE_GAP + 250);
  const end = toOutputTime(session, session.duration);
  const voiceEnd = third + VOICE_LEAD + SPEECH[2];
  assert.ok(end >= voiceEnd + VOICE_HOLD - 20, `the video ends after the last voice: ${end} ms`);
  assert.ok(end < voiceEnd + VOICE_HOLD + 250);

  // A recording that stopped early: no session, then a session with the first caption only.
  await rm(path.join(sessionDir, SESSION_FILE));
  const again = await record({ ...options, render: { voice } }, run);
  const times = captionTimes(again.session);
  assert.ok(times[1] - times[0] >= SPEECH[0] + pause, 'the lines of the clips give the pace');
  const events = again.session.events.filter((event) => event.type !== 'caption');
  const [opening] = again.session.events.filter((event) => event.type === 'caption');
  await saveSession(sessionDir, { ...again.session, events: [...events, opening] });
  const after = captionTimes((await record({ ...options, render: { voice } }, run)).session);
  assert.ok(after[2] - after[1] >= SPEECH[1] + pause, 'also after a recording with one caption');

  const silent = await record({ ...options, render: { voice: { ...voice, enabled: false } } }, run);
  const [one, two] = captionTimes(silent.session);
  assert.ok(two - one < 200, 'a voice that is off does not change the recording');
});
