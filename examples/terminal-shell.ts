import path from 'node:path';
import { defineScreencast } from 'autokast';

/**
 * A terminal alone: runs tests in a shell and shows the result. It needs the `node-pty`
 * package.
 */
export default defineScreencast({
  name: 'terminal-shell',
  viewport: { width: 960, height: 540 },
  // The zoom needs more pixels than the default scale gives.
  deviceScaleFactor: 3,
  terminal: {
    command: ['bash', '--norc', '--noprofile'],
    env: { PS1: '$ ' },
    cwd: path.join(import.meta.dirname, '..'),
    fontSize: 16,
  },
  render: {
    frame: { chrome: 'window', chromeTheme: 'dark', title: 'Terminal' },
    // The mouse has no use in a terminal alone.
    cursor: { visible: false },
  },

  async setup({ terminal }) {
    await terminal!.waitForText('$');
  },

  async run(cast) {
    const { terminal } = cast;
    await cast.wait(400);
    await cast.type('ls test/terminal');
    await cast.press('Enter');
    await terminal.waitForText('source.test.ts');
    await cast.wait(800);

    await cast.type('node --test test/terminal/*.test.ts');
    await cast.press('Enter');
    // The tests take the time that they take: the video does not show the wait.
    await cast.cut(() => terminal.waitForText(/ℹ fail \d+/));
    await cast.wait(600);
    await cast.zoomTo(await terminal.find(/ℹ pass \d+/), { level: 'medium' });
    await cast.wait(1600);
    await cast.zoomOut();
    await cast.wait(600);
  },
});
