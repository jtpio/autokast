import { defineScreencast } from 'autokast';
import { startSite } from './terminal/serve.ts';

const PROMPT = 'Add a dark mode toggle to the header of the page.';
const QUESTION = 'Do you want to proceed?';
const site = await startSite();

/**
 * A coding agent beside the page that it changes. It needs the `node-pty` package, and
 * Claude Code on the `PATH`, with a login. Each recording is a real session of the agent,
 * so no two recordings are the same.
 */
export default defineScreencast({
  name: 'terminal-agent',
  url: site.url,
  timeout: 20_000,
  cursor: { start: { x: 960, y: 560 } },
  terminal: {
    command: ['claude', '--permission-mode', 'acceptEdits'],
    cwd: site.root,
  },

  async setup({ page, terminal }) {
    const term = terminal!;
    await term.waitForText(/trust this folder|accept edits/);
    // The agent drops the keys that come while a screen starts.
    await term.waitForIdle(1000);
    if ((await term.text()).includes('trust this folder')) {
      // "No" is the default answer.
      await page.keyboard.press('ArrowDown');
      await term.waitForText('❯ Yes, I trust this folder');
      await page.keyboard.press('Enter');
    }
    await term.waitForText('accept edits');
    await term.waitForIdle(800);
    await term.app.getByRole('heading', { name: 'Today' }).waitFor();
  },

  async run(cast) {
    const { terminal } = cast;
    const app = terminal.app;
    await cast.wait(600);
    await cast.type(PROMPT);
    await cast.wait(400);
    await cast.press('Enter');

    // The agent works: play this part faster. The agent can ask to run a command, and it
    // blinks while it waits for the answer, so it is not idle then. Agree to a syntax
    // check, and refuse all other commands.
    await cast.speed(3, async () => {
      const events = { text: QUESTION, idle: 2500 };
      while ((await terminal.waitFor(events, { timeout: 180_000 })) === 'text') {
        await cast.wait(1500);
        await cast.press((await terminal.text()).includes('node --check') ? 'Enter' : 'Escape');
        await cast.wait(1500);
      }
    });
    await cast.wait(800);

    // The script does not know the markup that the agent writes: find the toggle by its
    // place in the page.
    await cast.click(app.locator('header').locator('button, input, [role="switch"]').first());
    await cast.wait(1500);
    await cast.click(app.getByRole('checkbox').nth(1));
    await cast.wait(1500);
  },
});
