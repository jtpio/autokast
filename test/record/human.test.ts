import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { record } from '../../src/record/index.ts';
import type { ActionEvent, Cast, CursorSample, Session } from '../../src/types.ts';
import { serve, type TestServer } from './helpers.ts';

const PAGE = `<!doctype html><body style="margin:0;font:16px sans-serif">
<button id="save" style="position:absolute;left:900px;top:80px;width:120px;height:38px">Save</button>
<div id="card" style="position:absolute;left:300px;top:300px;width:90px;height:60px;background:#4a7bd8"></div>
<p id="line" style="position:absolute;left:500px;top:500px;width:320px;height:22px;margin:0">One line of text to show.</p>
<script>
  window.log = [];
  document.getElementById('save').addEventListener('click', () => log.push('click'));
</script></body>`;

let server: TestServer;
let dir: string;

before(async () => {
  server = await serve({ '/': PAGE });
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-human-'));
});

after(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

/**
 * The cursor samples of the first action whose call starts with `call`.
 */
function samplesOf(session: Session, call: string): CursorSample[] {
  const action = session.events.find(
    (event): event is ActionEvent => event.type === 'action' && event.call.startsWith(call),
  )!;
  return session.cursor.filter((sample) => sample.t >= action.t && sample.t <= action.end);
}

/**
 * The samples of the last part of an action, after the move to the start of a gesture.
 */
function gestureOf(session: Session, call: string): CursorSample[] {
  const samples = samplesOf(session, call);
  const from = samples[0].t + 0.45 * (samples.at(-1)!.t - samples[0].t);
  return samples.filter((sample) => sample.t >= from);
}

function travel(samples: CursorSample[]): number {
  let length = 0;
  for (let i = 1; i < samples.length; i++) {
    length += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
  }
  return length;
}

async function run(cast: Cast): Promise<string[]> {
  await cast.wait(2600);
  await cast.click('#save');
  await cast.hover('#card', { hold: 2400 });
  await cast.circle('#card');
  await cast.underline('#line');
  return cast.page.evaluate(() => (window as unknown as { log: string[] }).log);
}

it('keeps the cursor still in a wait, without the human option', async () => {
  let log: string[] = [];
  const { session } = await record(
    { url: server.url, sessionDir: path.join(dir, 'plain') },
    async (cast) => {
      log = await run(cast);
    },
  );
  assert.deepEqual(log, ['click']);
  assert.equal(travel(samplesOf(session, 'wait(')), 0);
});

it('moves the cursor as a person does, with the human option', async () => {
  let log: string[] = [];
  const { session } = await record(
    { url: server.url, sessionDir: path.join(dir, 'human'), cursor: { human: true } },
    async (cast) => {
      log = await run(cast);
    },
  );
  assert.deepEqual(log, ['click'], 'a click is exact after a move that goes past its target');

  const start = { x: 640, y: 360 };
  const wait = samplesOf(session, 'wait(');
  assert.ok(travel(wait) > 10, `the cursor moves in a long wait: ${travel(wait)} px`);
  for (const sample of wait) {
    assert.ok(Math.hypot(sample.x - start.x, sample.y - start.y) < 70, 'it stays near its place');
  }

  const hover = samplesOf(session, 'hover(');
  const held = hover.filter((sample) => sample.t > hover[0].t + 1200);
  assert.ok(travel(held) > 5, 'the cursor moves in a long hold');
  for (const sample of held) {
    assert.ok(sample.x >= 300 && sample.x <= 390 && sample.y >= 300 && sample.y <= 360);
  }
});

it('shows an element with a circle and with an underline', async () => {
  const { session } = await record(
    { url: server.url, sessionDir: path.join(dir, 'gestures') },
    async (cast) => {
      await cast.circle('#card');
      await cast.underline('#line');
    },
  );
  // The card is 90x60 at (300, 300): the circle goes around it, in all directions.
  const center = { x: 345, y: 330 };
  const circle = gestureOf(session, 'circle(');
  const quadrants = new Set(
    circle.map((sample) => `${sample.x > center.x ? 'E' : 'W'}${sample.y > center.y ? 'S' : 'N'}`),
  );
  assert.equal(quadrants.size, 4);
  for (const sample of circle) {
    const inside = sample.x > 300 && sample.x < 390 && sample.y > 300 && sample.y < 360;
    assert.ok(!inside, 'the circle does not cross the element');
  }

  // The line is 320x22 at (500, 500): the cursor goes below it, along its width.
  const line = gestureOf(session, 'underline(');
  const xs = samplesOf(session, 'underline(').map((sample) => sample.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 250, 'the underline has the width of the line');
  for (const sample of line) {
    assert.ok(sample.y > 523 && sample.y < 531, `below the line: ${sample.y}`);
  }
});
