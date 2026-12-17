import { defineScreencast } from 'autokast';
import { startSite } from './terminal/serve.ts';

const TASK = 'Call the plumber';
const site = await startSite();

/**
 * A shell beside a page: a command changes a file, and the page shows the change. It
 * needs the `node-pty` package.
 */
export default defineScreencast({
  name: 'terminal-split',
  url: site.url,
  cursor: { start: { x: 960, y: 560 } },
  terminal: {
    command: ['bash', '--norc', '--noprofile'],
    env: { PS1: '$ ' },
    cwd: site.root,
  },

  async setup({ terminal }) {
    await terminal!.waitForText('$');
    await terminal!.app.getByText('Record the demo').waitFor();
  },

  async run(cast) {
    const { terminal } = cast;
    const app = terminal.app;
    await cast.wait(400);
    await cast.type('cat tasks.txt');
    await cast.press('Enter');
    await terminal.waitForText('Plan the next sprint');
    await cast.wait(800);

    await cast.type(`echo "${TASK}" >> tasks.txt`);
    await cast.press('Enter');
    await app.getByText(TASK).waitFor();
    await cast.spotlight(app.getByRole('listitem').filter({ hasText: TASK }));
    await cast.wait(600);

    await cast.click(app.getByRole('listitem').filter({ hasText: TASK }).getByRole('checkbox'));
    await cast.wait(1200);
  },
});
