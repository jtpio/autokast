# JupyterLab, Notebook and JupyterLite

Setup and known problems only. Find the locators when you explore the app, as for any other
app.

Verified with JupyterLab 4.6 and JupyterLite 0.9.

## Server and start state

Start a server without a token, on a copy of your files, with clean settings:

```sh
export JUPYTERLAB_SETTINGS_DIR="$(mktemp -d)"   # theme changes stay out of the user settings
export JUPYTERLAB_WORKSPACES_DIR="$(mktemp -d)"
mkdir -p "$JUPYTERLAB_SETTINGS_DIR/@jupyterlab/apputils-extension"
echo '{ "fetchNews": "false", "checkForUpdates": false }' \
  > "$JUPYTERLAB_SETTINGS_DIR/@jupyterlab/apputils-extension/notification.jupyterlab-settings"
jupyter lab --no-browser --port 8888 --IdentityProvider.token='' --ServerApp.root_dir="$WORK"
```

- The notification setting removes the "Jupyter news" prompt, which otherwise appears in the
  recording.
- Open `http://localhost:8888/lab?reset`, and wait for the app in `setup`:

  ```ts
  await page.locator('.jp-Launcher').waitFor();
  await page.locator('#jupyterlab-splash').waitFor({ state: 'detached' });
  ```

- `?reset` restores the layout only. The theme, the running kernels and the files from an
  earlier run stay, so names such as `Untitled.ipynb` do not repeat. Reset them through the
  REST API in `setup`. The API needs the XSRF cookie:

  ```ts
  const xsrf = (await page.context().cookies()).find((c) => c.name === '_xsrf')?.value ?? '';
  await page.request.delete('http://localhost:8888/api/contents/Untitled.ipynb', {
    headers: { 'X-XSRFToken': xsrf },
    failOnStatusCode: false,
  });
  ```

- [`examples/jupyterlab`](https://github.com/jtpio/autokast/tree/main/examples/jupyterlab)
  in the autokast repository has `serve.sh` and `reset.ts`, which do all of this. The npm
  package does not include them.
- The same server serves Notebook at `/tree`. A notebook opens at `/notebooks/<path>`.

## Known problems

- **Waits.** The video shows the waits of JupyterLab (kernel start, cell runs, documents
  that open). Put a wait in `cast.cut` only when the user asks to skip the waits.
- **Kernel start.** After a new notebook opens, wait until the kernel is ready:
  `await page.locator('.jp-Notebook-ExecutionIndicator[data-status="idle"]').waitFor()`.
- **Kernel time.** In frame-perfect mode, the kernel runs in real time, but the page clock
  runs 3 to 4 times slower. A cell that takes 2 s finishes after about half a second of
  video. To show a running cell, make it run longer, and wait for its end.
- **Cell output.** After `Shift+Enter`, wait until the output exists, for example
  `page.locator('.jp-OutputArea-output img').waitFor()`. The idle indicator can still show
  the earlier idle state for a moment.
- **A document that opens** shows a blank panel or a spinner first. Wait until the content
  is there and `.jp-Spinner` is detached. To skip the waits, pass `{ afterClick: 0 }` to the
  click and do this wait in `cast.cut`.
- **Cell toolbar.** The toolbar of the active cell covers the right end of its editor. Click
  an editor at `position: { x: 0.75, y: 0.5 }` or further left.
- **Figures.** Keep them small enough for the viewport, for example `figsize=(9, 3.2)` at
  1280x720. A trailing `;` on the last line hides the text representation of a plot call.
- **Theme change.** It shows the splash screen for a moment. Wait for its end (in
  `cast.cut` when the user asks to skip the waits):

  ```ts
  await page.locator('body[data-jp-theme-light="false"]').waitFor({ state: 'attached' });
  await page.locator('#jupyterlab-splash').waitFor({ state: 'detached' });
  ```

  `body` needs `{ state: 'attached' }`: Playwright does not see it as visible. In the command
  palette, use the query `jupyterlab dark`: the query `dark` alone selects another command.

- **Split view.** Drag a document tab to the right third of the main area:
  `cast.drag(tab, '#jp-main-dock-panel', { toPosition: { x: 0.85, y: 0.5 } })`. Close the
  sidebar first (click its active tab): in a narrow panel, the notebook toolbar wraps over
  the content.
- **Empty notebook.** A notebook that is scrolled down and then hidden behind another tab can
  be empty when it shows again in a split view. Scroll it to the top first.

## JupyterLite

- Build and serve a site: `jupyter lite build --contents <dir> --output-dir <site>`, then serve
  `<site>` with any static server and open `/lab/index.html`. The build writes a cache file
  into the current directory, so run it in a temporary directory. `--contents` needs
  `jupyter-server` in the same environment.
  [`examples/jupyterlite/serve.sh`](https://github.com/jtpio/autokast/blob/main/examples/jupyterlite/serve.sh)
  in the autokast repository does this.
- The kernel indicator shows `idle` before the kernel exists. Wait for the output, not for
  the indicator.
- The first kernel start loads Pyodide, and each first import loads its package: several
  seconds each. Warm the cache to make them short (next point). Cut them only when the user
  asks to skip the waits.
- Each recording uses a new browser profile with an empty cache. To make the recorded part
  fast, warm the cache in `setup` on the same page: start a Console from the launcher, run
  the imports the video needs, wait for the output, then load `/lab/index.html?reset` again.
- Pyodide comes from a CDN. When the browser needs a proxy, pass it in the definition:
  `browser: { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } }`.
- The notebook has no empty space after its last cell, so the last cell cannot scroll to the
  center of the panel.
