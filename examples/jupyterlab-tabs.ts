import { defineScreencast } from 'autokast';
import { resetJupyterLab } from './jupyterlab/reset.ts';

const BASE = process.env.JUPYTER_URL ?? 'http://localhost:8888';

/**
 * Browser tabs: JupyterLab opens the notebook in Notebook 7 in a new tab. The cursor then
 * clicks the first tab, opens a new tab with a typed URL, and closes the two other tabs.
 * Start the server with `examples/jupyterlab/serve.sh` first, with the `notebook` package
 * installed: it adds the Notebook button to JupyterLab.
 */
export default defineScreencast({
  name: 'jupyterlab-tabs',
  url: `${BASE}/lab?reset`,
  // The viewport fills a 1920x1080 video below the browser toolbar and the tab strip.
  viewport: { width: 1280, height: 657 },
  render: { preset: 'plain', frame: { chrome: 'browser' } },

  async setup({ page }) {
    await resetJupyterLab(page, BASE);
    await page.goto(`${BASE}/lab/tree/weather-report.ipynb?reset`);
    await page.locator('#jupyterlab-splash').waitFor({ state: 'detached' });
    await page.locator('.jp-Notebook .jp-Cell').first().waitFor();
    await page.locator('.jp-Notebook-ExecutionIndicator[data-status="idle"]').waitFor();
  },

  async run(cast) {
    const lab = cast.page;
    const switcher = lab.locator('[data-jp-item-name="interfaceSwitcher"]').getByRole('button');

    await cast.wait(500);
    const notebook = await cast.newTab(() => cast.click(switcher, { afterClick: 0 }), {
      cut: true,
    });
    await cast.cut(async () => {
      await notebook.locator('.jp-Notebook .jp-Cell').first().waitFor();
      await notebook.locator('.jp-Notebook-ExecutionIndicator[data-status="idle"]').waitFor();
    });
    await cast.wait(700);
    await cast.scroll({ y: 520 }, { at: notebook.locator('.jp-Notebook') });
    await cast.wait(900);

    await cast.switchTab(0);
    await cast.wait(1000);

    const tree = await cast.newTab(`${BASE}/tree`, { cut: true });
    await cast.cut(() => tree.locator('.jp-DirListing-item').first().waitFor());
    await cast.hover(tree.locator('.jp-DirListing-item', { hasText: 'weather-report.ipynb' }), {
      hold: 900,
    });

    await cast.closeTab();
    await cast.wait(700);
    await cast.closeTab(1);
    await cast.wait(1000);
  },
});
