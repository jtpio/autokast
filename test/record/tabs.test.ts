import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { record } from '../../src/record/index.ts';
import { tabLabel } from '../../src/record/tabs.ts';
import type {
  CaptureMode,
  ChromeClickEvent,
  MouseButtonEvent,
  Session,
  TabEvent,
} from '../../src/types.ts';
import { serve, type TestServer } from './helpers.ts';

function page(title: string, color: string, body = ''): string {
  return `<!doctype html><title>${title}</title>
<body style="margin:0;height:100vh;background:${color};font:20px sans-serif">${body}</body>`;
}

let server: TestServer;
let dir: string;

before(async () => {
  server = await serve({
    '/': page(
      'Home',
      'rgb(255, 0, 0)',
      `<a id="docs" href="/docs" target="_blank">Docs</a>
       <a id="news" href="/news" target="_blank">News</a>`,
    ),
    '/docs': page(
      'Docs',
      'rgb(0, 0, 255)',
      `<script>setTimeout(() => (document.title = 'Docs ready'), 100)</script>`,
    ),
    '/news': page('News', 'rgb(0, 160, 0)'),
  });
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-tabs-'));
});

after(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

function tabEvents(session: Session): TabEvent[] {
  return session.events.filter((event): event is TabEvent => event.type === 'tab');
}

/**
 * Color in the middle of the last frame at or before record time `t`.
 */
async function colorAt(session: Session, t: number): Promise<number[]> {
  const frame = session.frames.findLast((f) => f.t <= t)!;
  const image = await loadImage(path.join(dir, frame.file));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const data = context.getImageData(image.width / 2, image.height / 2, 1, 1).data;
  return [...data.slice(0, 3)].map((v) => Math.round(v / 32) * 32);
}

it('labels a tab with its title, else its address', () => {
  assert.equal(tabLabel(' Docs ', 'http://x/docs'), 'Docs');
  assert.equal(tabLabel('', 'https://example.org/a'), 'example.org/a');
  assert.equal(tabLabel('', 'about:blank'), 'New Tab');
});

for (const mode of ['realtime', 'frame-perfect'] as CaptureMode[]) {
  describe(`tabs (${mode})`, () => {
    it('follows new tabs, switches and closes them', async () => {
      const { session } = await record(
        {
          url: server.url,
          sessionDir: dir,
          capture: { mode },
          viewport: { width: 640, height: 400 },
          render: { frame: { chrome: 'browser' } },
          pacing: { startDelay: 100, endDelay: 100 },
        },
        async (cast) => {
          const home = cast.page;
          const docs = await cast.newTab(() => cast.click('#docs'));
          assert.equal(cast.page, docs);
          await docs.waitForFunction(() => document.title === 'Docs ready');
          await cast.wait(300);
          cast.marker('docs');
          await cast.switchTab(0);
          assert.equal(cast.page, home);
          await cast.wait(300);
          cast.marker('home');
          await assert.rejects(cast.click(docs.locator('body')), /not in the active tab/);
          // Without cast.newTab, the new tab becomes the active tab by itself.
          await cast.click('#news');
          await cast.page.waitForURL(`${server.url}/news`);
          await cast.wait(300);
          cast.marker('news');
          assert.deepEqual(
            cast.tabs.map((p) => new URL(p.url()).pathname),
            ['/', '/docs', '/news'],
          );
          await cast.closeTab();
          assert.equal(cast.page, home);
          await cast.newTab(`${server.url}/docs`);
          assert.equal(cast.tabs.length, 3);
          await cast.wait(300);
          cast.marker('typed');
        },
      );
      const at = (label: string) =>
        session.events.find((e) => e.type === 'marker' && e.label === label)!.t;
      assert.deepEqual(await colorAt(session, at('docs')), [0, 0, 256]);
      assert.deepEqual(await colorAt(session, at('home')), [256, 0, 0]);
      assert.deepEqual(await colorAt(session, at('news')), [0, 160, 0]);
      assert.deepEqual(await colorAt(session, at('typed')), [0, 0, 256]);

      const events = tabEvents(session);
      const changes = events
        .filter((e) => e.action !== 'title')
        .map(({ action, tab, index }) => [action, tab, index].filter((v) => v !== undefined));
      assert.deepEqual(changes, [
        ['open', 0, 0],
        ['open', 1, 1],
        ['select', 0],
        ['open', 2, 2],
        ['select', 0],
        ['close', 2],
        ['open', 3, 2],
      ]);
      const titles = (tab: number) =>
        events.filter((e) => e.tab === tab && e.title !== undefined).map((e) => e.title);
      assert.deepEqual(titles(0), ['Home']);
      assert.equal(titles(1).at(-1), 'Docs ready');
      assert.deepEqual(titles(2), ['News']);
      assert.equal(titles(3)[0], 'New Tab');
      assert.equal(titles(3).at(-1), 'Docs ready');
      const urls = session.events.filter((e) => e.type === 'url').map((e) => e.url);
      assert.equal(urls.at(-1), `${server.url}/docs`);
      // The load of each new tab is cut from the video.
      assert.ok(session.events.filter((e) => e.type === 'cut').length >= 3);

      // With the browser frame, the cursor clicks the tab, the close button and the new
      // tab button above the page. The page gets no press there, and the cursor is an arrow.
      const clicks = session.events.filter((e): e is ChromeClickEvent => e.type === 'chromeClick');
      assert.deepEqual(
        clicks.map((e) => [e.control, e.tab]),
        [
          ['tab', 0],
          ['close', 2],
          ['new', undefined],
        ],
      );
      const presses = session.events.filter(
        (e): e is MouseButtonEvent => e.type === 'mouseDown' && e.y < 0,
      );
      assert.equal(presses.length, 3);
      for (const click of clicks) {
        assert.ok(click.y < 0 && click.at > click.t, JSON.stringify(click));
        const sample = session.cursor.findLast((c) => c.t <= click.at)!;
        assert.ok(Math.hypot(sample.x - click.x, sample.y - click.y) < 1);
        // The cursor travels to the control and back to the page without a jump.
        const way = session.cursor.filter((c) => c.t >= click.t);
        const steps = way.slice(1, 40).map((c, i) => Math.hypot(c.x - way[i].x, c.y - way[i].y));
        assert.ok(Math.max(...steps) < 45, `steps ${steps.map(Math.round)}`);
        assert.ok(way.some((c) => c.t < click.at && c.y < click.y / 2));
        const style = session.events.findLast((e) => e.type === 'cursorStyle' && e.t <= click.at);
        assert.equal(style?.type === 'cursorStyle' && style.style, 'default');
      }
      const select = tabEvents(session).find((e) => e.action === 'select')!;
      assert.ok(select.t >= presses[0].t, 'the tab changes at the press');
    });
  });
}
