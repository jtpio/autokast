import { defineScreencast } from 'autokast';

/**
 * The human cursor on the Orbit demo app: moves that go a little past their target, small
 * moves while the video waits, and gestures that show an element, as in a live demo.
 * Start the app with `node examples/demo-app/serve.mjs` first.
 */
export default defineScreencast({
  name: 'orbit-human',
  url: process.env.ORBIT_URL ?? 'http://localhost:4173',
  colorScheme: 'light',
  cursor: { start: { x: 900, y: 600 }, human: true },
  render: { background: 'dune' },

  async setup({ page }) {
    await page.getByTestId('card-ORB-118').waitFor();
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  },

  async run(cast) {
    const { page } = cast;
    const completed = page.getByTestId('stat-completed');

    await cast.click(page.getByRole('link', { name: 'Analytics' }));
    await cast.wait(1000);

    await cast.circle(completed);
    await cast.wait(1200);
    await cast.underline(completed.locator('.delta'));
    await cast.wait(1400);

    // Enter the bar from above, so that no other tooltip flashes on the way.
    await cast.moveTo(page.getByTestId('chart-bar-11'), { position: { x: 0.5, y: -0.3 } });
    await cast.hover(page.getByTestId('chart-bar-11'), { hold: 2000 });

    await cast.underline(page.getByTestId('team-row-maya'));
    await cast.wait(1200);
    await cast.click(page.getByRole('columnheader', { name: 'Cycle time' }));
    await cast.wait(2400);
  },
});
