import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveTheme } from '../../src/terminal/page.ts';
import { allowFrame } from '../../src/terminal/session.ts';
import { START_MARKER } from '../../src/terminal/asciicast.ts';
import { commandLine, ReplaySource, type TerminalClock } from '../../src/terminal/source.ts';

/**
 * A clock that moves only in `sleep`, so that the replay times are exact.
 */
class TestClock implements TerminalClock {
  time = 0;

  now(): number {
    return this.time;
  }

  async sleep(ms: number): Promise<void> {
    if (ms > 0) {
      this.time += ms;
    }
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('commandLine', () => {
  it('starts a list as it is', () => {
    assert.deepEqual(commandLine(['git', 'log', '--oneline']), {
      file: 'git',
      args: ['log', '--oneline'],
    });
  });

  it('runs a string through the system shell, and the shell of the user without a command', () => {
    const env = { SHELL: '/usr/bin/fish' };
    assert.deepEqual(commandLine('npm test | tail', 'linux', env), {
      file: '/bin/sh',
      args: ['-c', 'npm test | tail'],
    });
    assert.deepEqual(commandLine(undefined, 'darwin', env), { file: '/usr/bin/fish', args: [] });
    assert.deepEqual(commandLine(undefined, 'linux', {}), { file: '/bin/sh', args: [] });
    assert.deepEqual(commandLine(undefined, 'win32', {}), { file: 'powershell.exe', args: [] });
  });

  it('keeps the quotes of a string on Windows', () => {
    assert.deepEqual(commandLine('git commit -m "first commit"', 'win32', {}), {
      file: 'cmd.exe',
      args: '/d /s /c "git commit -m "first commit""',
    });
  });
});

describe('ReplaySource', () => {
  it('gives the output at its recorded times, from the start of the video', async () => {
    const clock = new TestClock();
    const seen: Array<[number, string]> = [];
    let exit: number | undefined;
    const source = new ReplaySource(
      [
        { t: 100, type: 'o', data: 'a' },
        { t: 400, type: 'o', data: 'b' },
        { t: 400, type: 'o', data: 'c' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push([clock.now(), chunk]), exit: (code) => (exit = code) },
    );
    await settle();
    // Without a start marker, the recording waits for the start of the video.
    assert.deepEqual(seen, []);
    assert.equal(source.held, true);
    source.begin();
    await settle();
    assert.equal(source.held, false);
    assert.deepEqual(seen, [
      [100, 'a'],
      [400, 'b'],
      [400, 'c'],
    ]);
    assert.equal(exit, 0);
  });

  it('waits for the input of the script at an input of the recording', async () => {
    const clock = new TestClock();
    const seen: Array<[number, string]> = [];
    const source = new ReplaySource(
      [
        { t: 100, type: 'o', data: '$ ' },
        { t: 5000, type: 'i', data: 'l' },
        { t: 5010, type: 'o', data: 'l' },
        { t: 5200, type: 'i', data: '\r' },
        { t: 5300, type: 'o', data: 'files' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push([clock.now(), chunk]), exit: () => {} },
    );
    source.begin();
    await settle();
    assert.deepEqual(seen, [[100, '$ ']]);
    assert.equal(source.waiting, 'l');

    // A report of the terminal is not the input of the user.
    source.write('\u001b[I', false);
    await settle();
    assert.equal(source.waiting, 'l');

    // The script is faster than the recording: the output keeps its delay after the input.
    clock.time = 900;
    source.write('l', true);
    await settle();
    assert.deepEqual(seen[1], [910, 'l']);
    assert.equal(source.waiting, '\r');

    clock.time = 2000;
    source.write('\r', true);
    await settle();
    assert.deepEqual(seen[2], [2100, 'files']);
    assert.deepEqual(source.mismatches, []);
  });

  it('continues with an input that is not the input of the recording, and keeps it', async () => {
    const clock = new TestClock();
    const seen: string[] = [];
    const source = new ReplaySource(
      [
        { t: 10, type: 'i', data: 'y' },
        { t: 20, type: 'o', data: 'yes' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push(chunk), exit: () => {} },
    );
    source.begin();
    source.write('n', true);
    await settle();
    assert.deepEqual(seen, ['yes']);
    assert.deepEqual(source.mismatches, [{ expected: 'y', got: 'n' }]);
  });

  it('plays the part before the start marker in setup, and the rest from the start of the video', async () => {
    const clock = new TestClock();
    const seen: Array<[number, string]> = [];
    const source = new ReplaySource(
      [
        { t: 100, type: 'o', data: '$ ' },
        { t: 900, type: 'm', data: START_MARKER },
        { t: 1000, type: 'o', data: 'late' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push([clock.now(), chunk]), exit: () => {} },
    );
    await settle();
    assert.deepEqual(seen, [[100, '$ ']]);
    assert.equal(source.held, false);

    // The setup of the replay took longer: the output keeps its delay after the start.
    clock.time = 3000;
    source.begin();
    await settle();
    assert.deepEqual(seen[1], [3100, 'late']);
  });

  it('gives the output of setup at once when the video starts before it', async () => {
    const seen: Array<[number, string]> = [];
    let wake = () => {};
    const clock: TerminalClock & { time: number } = {
      time: 0,
      now() {
        return this.time;
      },
      // The clock stops in the first wait, as while a setup takes its time.
      sleep() {
        return new Promise<void>((resolve) => {
          wake = resolve;
        });
      },
    };
    const source = new ReplaySource(
      [
        { t: 5000, type: 'o', data: 'a' },
        { t: 9000, type: 'o', data: 'b' },
        { t: 9500, type: 'm', data: START_MARKER },
        { t: 9600, type: 'o', data: 'c' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push([clock.now(), chunk]), exit: () => {} },
    );
    await settle();
    assert.deepEqual(seen, []);
    source.begin();
    wake();
    await settle();
    assert.deepEqual(seen, [
      [0, 'a'],
      [0, 'b'],
    ]);
  });

  it('stops when it is killed', async () => {
    const clock = new TestClock();
    const seen: string[] = [];
    let exit: number | undefined;
    const source = new ReplaySource(
      [
        { t: 10, type: 'i', data: 'y' },
        { t: 20, type: 'o', data: 'yes' },
      ],
      clock,
    );
    await source.start(
      { cols: 80, rows: 24 },
      { data: (chunk) => seen.push(chunk), exit: (code) => (exit = code) },
    );
    source.begin();
    await settle();
    source.kill();
    await settle();
    assert.deepEqual(seen, []);
    assert.equal(exit, undefined);
    assert.deepEqual(source.mismatches, []);
  });
});

describe('allowFrame', () => {
  it('removes the headers that refuse a frame, and keeps the others', () => {
    assert.deepEqual(
      allowFrame({
        'content-type': 'text/html',
        'X-Frame-Options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'; img-src *",
      }),
      {
        'content-type': 'text/html',
        'content-security-policy': "default-src 'self'; img-src *",
      },
    );
    assert.deepEqual(allowFrame({ 'Content-Security-Policy': "frame-ancestors 'none'" }), {});
  });

  it('removes the rule from each policy of a header', () => {
    assert.deepEqual(
      allowFrame({ 'content-security-policy': "default-src 'self', frame-ancestors 'none'" }),
      { 'content-security-policy': "default-src 'self'" },
    );
    assert.deepEqual(
      allowFrame({
        'content-security-policy': "frame-ancestors 'none'; img-src *, frame-ancestors 'self'",
      }),
      { 'content-security-policy': ' img-src *' },
    );
  });
});

describe('resolveTheme', () => {
  it('follows the color scheme, and dark is the default', () => {
    assert.equal(resolveTheme(undefined, undefined).background, '#0d1117');
    assert.equal(resolveTheme(undefined, 'light').background, '#ffffff');
    assert.equal(resolveTheme('light', 'dark').background, '#ffffff');
  });

  it('puts the colors of an object over the theme that is nearer to its background', () => {
    const light = resolveTheme({ background: '#fdf6e3', red: '#dc322f' }, undefined);
    assert.equal(light.background, '#fdf6e3');
    assert.equal(light.red, '#dc322f');
    assert.equal(light.foreground, '#1f2328');
    assert.equal(resolveTheme({ background: '#002b36' }, 'light').foreground, '#e6edf3');
    assert.equal(resolveTheme({ red: '#ff0000' }, 'light').foreground, '#1f2328');
  });
});
