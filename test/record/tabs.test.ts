import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describeSession } from '../../src/inspect.ts';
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
       <a id="news" href="/news" target="_blank">News</a>
       <button id="popup" onclick="window.open('/popup')">Popup</button>
       <div style="height:2000px"></div>`,
    ),
    '/docs': page(
      'Docs',
      'rgb(0, 0, 255)',
      `<script>setTimeout(() => (document.title = 'Docs ready'), 100)</script>`,
    ),
    '/news': page('News', 'rgb(0, 160, 0)'),
    '/popup': page(
      'Loading',
      'rgb(0, 0, 255)',
      `<button id="rename" onclick="opener.document.title = 'Home renamed'">Rename</button>
       <button id="save" onclick="document.title = 'Saved'">Save</button>
       <script>
         addEventListener('load', () => setTimeout(() => (document.title = 'example'), 500));
       </script>`,
    ),
    '/close': page(
      'Closer',
      'rgb(0, 160, 0)',
      `<button id="bye" onclick="window.close()">Bye</button>`,
    ),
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
          assert.ok(cast.page === docs, 'cast.page is docs');
          await docs.waitForFunction(() => document.title === 'Docs ready');
          await cast.wait(300);
          cast.marker('docs');
          await cast.switchTab(0);
          assert.ok(cast.page === home, 'cast.page is home');
          // The cursor is on the tab strip: a scroll brings it back to the page first.
          await cast.scroll({ y: 300 });
          assert.ok((await home.evaluate(() => scrollY)) > 0);
          await cast.scroll({ y: -300 });
          await cast.wait(300);
          cast.marker('home');
          await assert.rejects(cast.click(docs.locator('body')), /not in the active tab/);
          // Without cast.newTab, a tab that the page opens stays out of the video.
          await cast.click('#news');
          await cast.wait(300);
          cast.marker('news');
          assert.ok(cast.page === home, 'cast.page is home');
          assert.deepEqual(
            cast.tabs.map((p) => new URL(p.url()).pathname),
            ['/', '/docs'],
          );
          await cast.closeTab(1);
          assert.ok(cast.page === home, 'cast.page is home');
          const typed = await cast.newTab(`${server.url}/docs`, { cut: true });
          assert.equal(cast.tabs.length, 2);
          await cast.wait(300);
          cast.marker('typed');
          // A tab that closes itself: the video goes back to the tab that was active before.
          const closer = await cast.newTab(() =>
            cast.page.evaluate(() => {
              open('/close');
            }),
          );
          await cast.click(closer.locator('#bye'));
          await cast.wait(300);
          assert.ok(cast.page === typed, 'cast.page is typed');
          cast.marker('closed');
        },
      );
      const at = (label: string) =>
        session.events.find((e) => e.type === 'marker' && e.label === label)!.t;
      assert.deepEqual(await colorAt(session, at('docs')), [0, 0, 256]);
      assert.deepEqual(await colorAt(session, at('home')), [256, 0, 0]);
      assert.deepEqual(await colorAt(session, at('news')), [256, 0, 0]);
      assert.deepEqual(await colorAt(session, at('typed')), [0, 0, 256]);
      assert.deepEqual(await colorAt(session, at('closed')), [0, 0, 256]);

      const events = tabEvents(session);
      const changes = events
        .filter((e) => e.action !== 'title')
        .map(({ action, tab, index }) => [action, tab, index].filter((v) => v !== undefined));
      assert.deepEqual(changes, [
        ['open', 0, 0],
        ['open', 1, 1],
        ['select', 0],
        ['close', 1],
        ['open', 2, 1],
        ['open', 3, 2],
        ['select', 2],
        ['close', 3],
      ]);
      const titles = (tab: number) =>
        events.filter((e) => e.tab === tab && e.title !== undefined).map((e) => e.title);
      assert.deepEqual(titles(0), ['Home']);
      assert.equal(titles(1).at(-1), 'Docs ready');
      assert.equal(titles(2)[0], 'New Tab');
      assert.equal(titles(2).at(-1), 'Docs ready');
      const urls = session.events.filter((e) => e.type === 'url').map((e) => e.url);
      assert.equal(urls.at(-1), `${server.url}/docs`);
      // A short cut for each tab change, and a cut for the load that `cut: true` removes.
      const cuts = session.events.filter((e) => e.type === 'cut');
      assert.equal(cuts.length, 6);
      const addresses = session.events.filter((e) => e.type === 'url');
      const load = addresses[addresses.findIndex((e) => e.typing) + 1];
      assert.equal(load.url, `${server.url}/docs`);
      assert.ok(cuts.some((cut) => load.t >= cut.t && load.t <= cut.end));

      // With the browser frame, the cursor clicks the tab, the close button and the new
      // tab button above the page. The page gets no press there, and the cursor is an arrow.
      const clicks = session.events.filter((e): e is ChromeClickEvent => e.type === 'chromeClick');
      assert.deepEqual(
        clicks.map((e) => [e.control, e.tab]),
        [
          ['tab', 0],
          ['close', 1],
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

    it('follows the title of a tab that the page opens with window.open', async () => {
      const { session } = await record(
        {
          url: server.url,
          sessionDir: path.join(dir, `popup-${mode}`),
          capture: { mode },
          viewport: { width: 640, height: 400 },
          render: { frame: { chrome: 'browser' } },
          pacing: { startDelay: 100, endDelay: 100 },
        },
        async (cast) => {
          const popup = await cast.newTab(() => cast.click('#popup'));
          await popup.waitForFunction(() => document.title === 'example');
          // The popup changes the title of the tab in the background.
          await cast.click('#rename');
          await cast.cut(async () => {
            await cast.click('#save');
            await popup.waitForFunction(() => document.title === 'Saved');
          });
        },
      );
      const events = tabEvents(session);
      const titles = events.filter((e) => e.tab === 1).map((e) => e.title);
      assert.deepEqual(titles.slice(-2), ['example', 'Saved']);
      const changes = events.filter((e) => e.action === 'title');
      assert.deepEqual(
        changes.slice(-2).map((e) => [e.tab, e.title]),
        [
          [0, 'Home renamed'],
          [1, 'Saved'],
        ],
      );
      const cut = session.events.findLast((e) => e.type === 'cut')!;
      const saved = changes.at(-1)!;
      assert.ok(saved.t >= cut.t && saved.t <= cut.end, 'the title changes in the cut');
      const timeline = describeSession(session);
      assert.match(timeline, /tab 0 title "Home renamed"/);
      assert.match(timeline, /tab 1 title "Saved"/);
    });
  });
}

it('fails as without tabs when the page of the only tab closes', async () => {
  const sessionDir = path.join(dir, 'closed');
  await assert.rejects(
    record({ url: server.url, sessionDir, pacing: { startDelay: 100 } }, async (cast) => {
      await cast.page.close();
      await cast.click('#docs');
    }),
    /cast\.click\("#docs"\) failed.*closed/is,
  );
  await access(path.join(sessionDir, 'session.json'));
});
