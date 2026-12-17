import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { resolveOptions } from '../../src/record/defaults.ts';
import { record } from '../../src/record/index.ts';
import { START_MARKER, parseCast } from '../../src/terminal/asciicast.ts';
import type { Cast, RecordOptions, Session } from '../../src/types.ts';
import { serve, type TestServer } from './helpers.ts';

const SHELL: RecordOptions['terminal'] = { command: ['sh'], env: { PS1: 'ready$ ' } };
const PACING = { startDelay: 100, endDelay: 100 };
// The button also sends input for the program, as a page that is not the terminal can try.
const APP = `<!doctype html><html><body style="margin:0;font:16px sans-serif">
<button id="add" style="margin:40px" onclick="this.textContent = 'Added';
  window.__autokastTerminalMessage({ type: 'data', data: 'echo from-frame\\n', user: true })">Add</button>
</body></html>`;

let dir: string;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'autokast-terminal-'));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

function actions(session: Session): string[] {
  return session.events.flatMap((event) => (event.type === 'action' ? [event.call] : []));
}

function length(session: Session, call: string): number {
  const event = session.events.find((item) => item.type === 'action' && item.call === call);
  assert.ok(event && event.type === 'action', `no action ${call}`);
  return event.end - event.t;
}

describe('terminal', () => {
  it('runs a program, takes the keys of the script and saves the recording', async () => {
    const sessionDir = path.join(dir, 'program');
    let screen = '';
    let found = { x: 0, y: 0, width: 0, height: 0 };
    let pane = { x: 0, y: 0, width: 0, height: 0 };
    let code = -1;
    const { session, warnings } = await record(
      {
        sessionDir,
        viewport: { width: 800, height: 450 },
        terminal: SHELL,
        pacing: PACING,
      },
      async (cast) => {
        const { terminal } = cast;
        await cast.type('echo "sum: $((6 * 7))"\n');
        await terminal.waitForText('sum: 42');
        found = await terminal.find(/sum: \d+$/, { last: true });
        pane = (await terminal.locator.boundingBox())!;
        screen = await terminal.text();
        terminal.write('exit 3\n');
        code = await terminal.waitForExit();
      },
      async ({ terminal }) => {
        await terminal!.waitForText('ready$');
      },
    );
    assert.deepEqual(warnings, []);
    assert.equal(code, 3);
    assert.deepEqual(screen.split('\n'), ['ready$ echo "sum: $((6 * 7))"', 'sum: 42', 'ready$']);
    assert.deepEqual(pane, { x: 0, y: 0, width: 800, height: 450 });
    // The match is the second row, at the left of the text area, 7 cells wide.
    assert.ok(Math.abs(found.x - 12) < 1, JSON.stringify(found));
    assert.ok(found.y > 24 && found.y < 36, JSON.stringify(found));
    assert.ok(found.width > 50 && found.width < 65, JSON.stringify(found));
    assert.deepEqual(actions(session).slice(1), [
      'terminal.waitForText("sum: 42")',
      'terminal.find(/sum: \\d+$/)',
      'terminal.waitForExit()',
    ]);
    const cast = parseCast(await readFile(path.join(sessionDir, 'terminal.cast'), 'utf8'));
    assert.ok(cast.cols > 80 && cast.rows > 15, `${cast.cols}x${cast.rows}`);
    const input = cast.events.filter((event) => event.type === 'i').map((event) => event.data);
    assert.equal(input.join(''), 'echo "sum: $((6 * 7))"\rexit 3\n');
    const output = cast.events.filter((event) => event.type === 'o').map((event) => event.data);
    assert.match(output.join(''), /sum: 42\r\n/);
    // The marker of the start of the video comes after the prompt that `setup` waits for.
    const markers = cast.events.filter((event) => event.type === 'm');
    assert.deepEqual(
      markers.map((event) => event.data),
      [START_MARKER],
    );
    assert.ok(markers[0].t > cast.events.find((event) => event.type === 'o')!.t);
  });

  it('gives the exit code of a shell to a program that a signal stopped', async () => {
    let code = -1;
    await record(
      { sessionDir: path.join(dir, 'signal'), terminal: SHELL, pacing: PACING },
      async ({ terminal }) => {
        terminal.write('kill -9 $$\n');
        code = await terminal.waitForExit();
      },
    );
    assert.equal(code, 137);
  });

  it('shows all the output of a program that writes faster than the terminal shows', async () => {
    let screen = '';
    await record(
      {
        sessionDir: path.join(dir, 'fast'),
        viewport: { width: 640, height: 360 },
        terminal: SHELL,
        pacing: PACING,
      },
      async ({ terminal }) => {
        terminal.write('seq 1 400000; echo end-$((40 + 2))\n');
        await terminal.waitForText('end-42', { timeout: 60_000 });
        screen = await terminal.text();
      },
    );
    assert.match(screen, /399999\n400000\nend-42\nready\$$/);
  });

  it('plays a file without a start marker from the start of the video', async () => {
    const file = path.join(dir, 'other.cast');
    await writeFile(
      file,
      ['{"version":2,"width":60,"height":12}', '[0.2,"o","first\\r\\n"]', '[2,"o","second"]'].join(
        '\n',
      ),
    );
    const options: RecordOptions = {
      sessionDir: path.join(dir, 'other'),
      viewport: { width: 640, height: 360 },
      capture: { mode: 'frame-perfect' },
      terminal: { replay: file },
      pacing: PACING,
    };
    let start = 'not read';
    const { session } = await record(options, async ({ terminal }) => {
      start = await terminal.text();
      // The time limit is in the time of the video, which the page clock makes slow.
      await terminal.waitForText('second', { timeout: 2400 });
    });
    assert.equal(start, '');
    const wait = length(session, 'terminal.waitForText("second")');
    assert.ok(wait > 1700 && wait < 2300, `${wait} ms`);

    await assert.rejects(
      record(
        options,
        async () => {},
        async ({ terminal }) => {
          await terminal!.waitForText('first', { timeout: 300 });
        },
      ),
      /has no start marker, so it starts with the video/,
    );
  });

  it('plays a recording with the script that made it, and tells a different input', async () => {
    const sessionDir = path.join(dir, 'take');
    const take = path.join(dir, 'take.cast');
    const screens: string[] = [];
    const run = (text: string) => async (cast: Cast) => {
      await cast.type(`${text}\n`);
      await cast.terminal.waitForText('one two');
      screens.push(await cast.terminal.text());
    };
    const options = { sessionDir, viewport: { width: 800, height: 450 }, pacing: PACING };
    await record({ ...options, terminal: SHELL }, run('echo one two'));
    await copyFile(path.join(sessionDir, 'terminal.cast'), take);

    const replay = { ...options, terminal: { ...SHELL, replay: take } };
    const same = await record(replay, run('echo one two'));
    assert.deepEqual(same.warnings, []);
    assert.equal(screens[1], screens[0]);
    assert.equal(
      await readFile(path.join(sessionDir, 'terminal.cast'), 'utf8').then(
        (text) => parseCast(text).events.length,
      ),
      parseCast(await readFile(take, 'utf8')).events.length,
    );

    const other = await record(replay, run('echo ONE two'));
    assert.equal(screens[2], screens[0]);
    assert.equal(other.warnings.length, 1);
    assert.match(other.warnings[0], /"O" where the recording has "o"/);
  });

  it('keeps the real pace of a program in frame-perfect mode, and of a replay', async () => {
    const sessionDir = path.join(dir, 'pace');
    const take = path.join(dir, 'pace.cast');
    const run = async (cast: Cast) => {
      cast.terminal.write('sleep 0.6; echo finished\n');
      await cast.terminal.waitForText('finished\n');
    };
    const options: RecordOptions = {
      sessionDir,
      viewport: { width: 640, height: 360 },
      capture: { mode: 'frame-perfect' },
      pacing: PACING,
    };
    const live = await record({ ...options, terminal: SHELL }, run);
    const wait = 'terminal.waitForText("finished\\n")';
    assert.ok(length(live.session, wait) >= 550, `${length(live.session, wait)} ms`);
    await copyFile(path.join(sessionDir, 'terminal.cast'), take);
    const replay = await record({ ...options, terminal: { replay: take } }, run);
    assert.ok(
      Math.abs(length(replay.session, wait) - length(live.session, wait)) < 150,
      `${length(replay.session, wait)} ms, live ${length(live.session, wait)} ms`,
    );
  });

  it('does not tell a live program idle between its outputs in frame-perfect mode', async () => {
    let screen = '';
    await record(
      {
        sessionDir: path.join(dir, 'idle'),
        // Small frames, so that the page clock can go faster than the real clock.
        viewport: { width: 640, height: 360 },
        deviceScaleFactor: 1,
        capture: { mode: 'frame-perfect' },
        terminal: SHELL,
        pacing: PACING,
      },
      async ({ terminal }) => {
        // The pauses of the program are shorter than the idle time.
        terminal.write(
          'for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.3; done; echo end-$((40 + 2))\n',
        );
        await terminal.waitForIdle(600);
        screen = await terminal.text();
      },
    );
    assert.match(screen, /tick-6\nend-42\nready\$$/);
  });

  it('stops a program that ignores the hangup signal', async () => {
    let pid = 0;
    await record(
      {
        sessionDir: path.join(dir, 'stubborn'),
        terminal: { command: "trap '' HUP; echo pid-$$-end; sleep 60" },
        pacing: PACING,
      },
      async ({ terminal }) => {
        await terminal.waitForText(/pid-\d+-end/);
        pid = Number(/pid-(\d+)-end/.exec(await terminal.text())![1]);
      },
    );
    assert.ok(pid > 0);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 100 && alive(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(alive(), false);
  });

  it('waits for the first of a text, an idle time and the stop of the program', async () => {
    const seen: string[] = [];
    const { session } = await record(
      {
        sessionDir: path.join(dir, 'first'),
        viewport: { width: 640, height: 360 },
        terminal: SHELL,
        pacing: PACING,
      },
      async (cast) => {
        const { terminal } = cast;
        terminal.write('sleep 0.3; echo Proceed; sleep 5\n');
        seen.push(await terminal.waitFor({ text: /^Proceed$/m, idle: 2000 }));
        terminal.write('\u0003');
        seen.push(await terminal.waitFor({ text: 'never', idle: 300, exit: true }));
        terminal.write('exit\n');
        seen.push(await terminal.waitFor({ text: 'never', exit: true }));
        await assert.rejects(terminal.waitFor({}), /needs one of text, idle and exit/);
      },
    );
    assert.deepEqual(seen, ['text', 'idle', 'exit']);
    assert.deepEqual(actions(session).slice(0, 2), [
      'terminal.waitFor({ text: /^Proceed$/m, idle: 2000 })',
      'terminal.waitFor({ text: "never", idle: 300, exit: true })',
    ]);
  });

  it('names the wait that failed, with the screen of the terminal', async () => {
    const sessionDir = path.join(dir, 'failure');
    await assert.rejects(
      record({ sessionDir, terminal: SHELL, pacing: PACING }, async (cast) => {
        await cast.type('echo almost\n');
        await cast.terminal.waitForText('never', { timeout: 400 });
      }),
      (error: Error) => {
        assert.match(
          error.message,
          /^cast\.terminal\.waitForText\("never"\) failed at .* The terminal did not show "never" within 400 ms\./,
        );
        assert.match(
          error.message,
          /Terminal screen \(last rows\):\n {2}ready\$ echo almost\n {2}almost/,
        );
        return true;
      },
    );
    await assert.rejects(
      record({ sessionDir, terminal: SHELL, pacing: PACING }, async (cast) => {
        cast.terminal.write('while true; do printf .; sleep 0.1; done\n');
        await cast.terminal.waitForIdle(300, { timeout: 800 });
      }),
      /The terminal did not stay without output for 300 ms \(a program that blinks or animates while it waits is never idle: wait for a text\) within 800 ms\./,
    );
    await assert.rejects(
      record({ sessionDir, terminal: { command: 'exit 2' }, pacing: PACING }, async (cast) => {
        await cast.terminal.waitForText('never');
      }),
      /The terminal did not show "never"\.\nThe program of the terminal stopped with exit code 2\./,
    );
  });

  it('gives clear errors for a script without a terminal and for wrong options', async () => {
    const server = await serve({ '/': APP });
    try {
      await assert.rejects(
        record({ url: server.url, sessionDir: path.join(dir, 'none'), pacing: PACING }, (cast) =>
          cast.terminal.waitForIdle(),
        ),
        /cast\.terminal needs the terminal option of the script/,
      );
    } finally {
      await server.close();
    }
    await assert.rejects(
      record(
        { sessionDir: path.join(dir, 'none'), terminal: { replay: path.join(dir, 'no.cast') } },
        async () => {},
      ),
      /Could not open the terminal before the recording: The terminal recording ".*no\.cast" \(terminal\.replay\) does not exist\./,
    );
    assert.throws(() => resolveOptions({ terminal: { size: 2 } }), /terminal\.size must be/);
    assert.throws(() => resolveOptions({ terminal: { command: [] } }), /terminal\.command must be/);
    assert.throws(
      () => resolveOptions({ terminal: { side: 'middle' as 'left' } }),
      /terminal\.side must be/,
    );
    const { terminal } = resolveOptions({
      colorScheme: 'light',
      terminal: { env: { EXTRA: '1', PATH: undefined } },
    });
    assert.equal(terminal?.theme.background, '#ffffff');
    assert.equal(terminal?.env.EXTRA, '1');
    assert.equal(terminal?.env.TERM, 'xterm-256color');
    assert.equal('PATH' in (terminal?.env ?? {}), false);
  });
});

describe('terminal beside a page', () => {
  let app: TestServer;
  let strict: http.Server;
  let strictUrl: string;

  before(async () => {
    app = await serve({ '/': APP });
    // A server that refuses frames, as Django does by default, and that sends its first
    // page to another address.
    strict = http.createServer((request, response) => {
      const headers = {
        'content-type': 'text/html',
        'x-frame-options': 'DENY',
        'content-security-policy': "img-src *; frame-ancestors 'none', frame-ancestors 'none'",
      };
      if (request.url === '/') {
        response.writeHead(302, { ...headers, location: '/app' }).end();
        return;
      }
      response.writeHead(200, headers);
      response.end(APP);
    });
    await new Promise<void>((resolve) => strict.listen(0, resolve));
    strictUrl = `http://127.0.0.1:${(strict.address() as AddressInfo).port}`;
  });

  after(async () => {
    await app?.close();
    await new Promise((resolve) => strict.close(resolve));
  });

  it('shows the page of the URL in a frame, and the Cast acts in both', async () => {
    let button = { x: 0, y: 0, width: 0, height: 0 };
    let pane = { x: 0, y: 0, width: 0, height: 0 };
    let label = '';
    let screen = '';
    let binding = '';
    const { session } = await record(
      {
        url: app.url,
        sessionDir: path.join(dir, 'split'),
        viewport: { width: 1000, height: 500 },
        terminal: { ...SHELL, side: 'right', size: 0.4 },
        pacing: PACING,
      },
      async (cast) => {
        const { terminal } = cast;
        pane = (await terminal.locator.boundingBox())!;
        button = (await terminal.app.locator('#add').boundingBox())!;
        binding = await terminal.app
          .locator('body')
          .evaluate(
            () => typeof (window as unknown as Record<string, unknown>).__autokastTerminalMessage,
          );
        await cast.type('echo first\n');
        await cast.click(terminal.app.locator('#add'));
        label = await terminal.app.locator('#add').innerText();
        await cast.click(terminal.locator);
        await cast.type('echo second\n');
        await terminal.waitForText('second\n');
        screen = await terminal.text();
      },
    );
    assert.deepEqual(pane, { x: 600, y: 0, width: 400, height: 500 });
    assert.equal(binding, 'function');
    const urls = session.events.flatMap((event) => (event.type === 'url' ? [event.url] : []));
    assert.deepEqual(urls, [app.url]);
    assert.ok(button.x >= 40 && button.x + button.width < 600, JSON.stringify(button));
    assert.equal(label, 'Added');
    assert.match(screen, /^ready\$ echo first\nfirst\nready\$ echo second\nsecond\nready\$$/);
    const clicks = session.events.flatMap((event) => (event.type === 'mouseDown' ? [event] : []));
    assert.equal(clicks.length, 2);
    assert.ok(clicks[0].x < 600 && clicks[1].x > 600, JSON.stringify(clicks));
  });

  it('scrolls to a target of the page that is not in view', async () => {
    const tall = await serve({ '/': `<div style="height:1500px"></div>${APP}` });
    let label = '';
    try {
      const { session } = await record(
        {
          url: tall.url,
          sessionDir: path.join(dir, 'split-scroll'),
          viewport: { width: 1000, height: 500 },
          terminal: SHELL,
          pacing: PACING,
        },
        async (cast) => {
          const button = cast.terminal.app.locator('#add');
          await cast.click(button);
          label = await button.innerText();
        },
      );
      assert.equal(label, 'Added');
      const click = session.events.find((event) => event.type === 'mouseDown');
      assert.ok(click && click.type === 'mouseDown' && click.x > 500 && click.y < 500);
    } finally {
      await tall.close();
    }
  });

  it('gets the focus back without a click, and warns about frame-perfect mode', async () => {
    let screen = '';
    const { warnings } = await record(
      {
        url: app.url,
        sessionDir: path.join(dir, 'split-focus'),
        viewport: { width: 1000, height: 500 },
        capture: { mode: 'frame-perfect' },
        terminal: SHELL,
        pacing: PACING,
      },
      async (cast) => {
        const { terminal } = cast;
        await cast.click(terminal.app.locator('#add'));
        await terminal.focus();
        await cast.type('sleep 30\n');
        await cast.press('Control+C');
        await cast.type('echo back\n');
        await terminal.waitForText('back\n');
        screen = await terminal.text();
      },
    );
    assert.match(screen, /sleep 30\n[^]*ready\$ echo back\nback\n/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /looks faster than it is/);
  });

  it('shows a page whose server refuses frames', async () => {
    let label = '';
    let address = '';
    let screen = '';
    await record(
      {
        url: strictUrl,
        sessionDir: path.join(dir, 'strict'),
        terminal: { ...SHELL, side: 'bottom', size: 0.3 },
        pacing: PACING,
      },
      async (cast) => {
        const { terminal } = cast;
        await terminal.waitForText('ready$');
        screen = await terminal.text();
        await cast.click(terminal.app.locator('#add'));
        label = await terminal.app.locator('#add').innerText();
        address = await terminal.app.locator('body').evaluate(() => location.pathname);
      },
    );
    assert.equal(label, 'Added');
    assert.equal(address, '/app');
    // The page loaded two times: the terminal shows the output of the program one time.
    assert.equal(screen, 'ready$');
  });

  it('tells when the page does not load', async () => {
    await assert.rejects(
      record(
        { url: 'http://127.0.0.1:9', sessionDir: path.join(dir, 'down'), terminal: SHELL },
        async () => {},
      ),
      /Could not open the terminal before the recording: The page http:\/\/127\.0\.0\.1:9 did not load beside the terminal\./,
    );
    await assert.rejects(
      record(
        { url: 'file:///tmp/x.html', sessionDir: path.join(dir, 'down'), terminal: SHELL },
        async () => {},
      ),
      /A terminal shows beside a page with an http or https URL only/,
    );
  });
});
