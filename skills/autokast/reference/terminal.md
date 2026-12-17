# Terminal

The `terminal` option shows a real terminal in the page and runs a program in it: a shell, a
command-line tool or a coding agent. With a `url`, the page of the URL shows beside the
terminal, so that the video shows a program and its effect on an app.

Verified with bash and with Claude Code 2.1.

## Setup

A program needs one more package. A replay of a saved session does not.

```sh
npm install --save-dev node-pty
```

On Linux, `node-pty` builds from source and needs a compiler. Where that is not possible,
install `@lydell/node-pty`, which has prebuilt binaries: autokast uses it too.

## Script

```ts
import { defineScreencast } from 'autokast';

export default defineScreencast({
  name: 'tests',
  viewport: { width: 960, height: 540 },
  terminal: {
    command: ['bash', '--norc', '--noprofile'],
    env: { PS1: '$ ' },
    cwd: '../my-project',
  },
  render: {
    frame: { chrome: 'window', chromeTheme: 'dark', title: 'Terminal' },
    cursor: { visible: false },
  },

  async setup({ terminal }) {
    await terminal!.waitForText('$');
  },

  async run(cast) {
    const { terminal } = cast;
    await cast.type('npm test');
    await cast.press('Enter');
    await terminal.waitForText(/pass \d+/, { timeout: 60_000 });
    await cast.zoomTo(await terminal.find(/pass \d+/), { level: 'medium' });
    await cast.wait(1500);
    await cast.zoomOut();
  },
});
```

- `terminal.command` is a list (the program and its arguments) or a string for the system
  shell (`/bin/sh`, or `cmd.exe` on Windows). Without it, the shell of the user starts, with the prompt and the configuration of the
  user: for a clean prompt, use the command and the `PS1` of the example.
- The program gets the environment of the recording plus `terminal.env`. Do not show a
  secret: a program that prints its environment prints it in the video.
- The terminal has the keyboard focus when the recording starts. `cast.type` and
  `cast.press` go to the program: `cast.press('Control+C')`, `cast.press('Escape')`,
  `cast.press('ArrowDown')`. Do not pass `into` to `cast.type`.
- In `setup`, send keys with `page.keyboard`, or text with `terminal.write('ls\n')`.

## Waits

A terminal has no locators for its text. `cast.terminal` (and `terminal` in `setup`) has the
waits:

| Call                                     | Use                                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terminal.waitForText(pattern)`          | Waits until the screen shows a string. A regular expression gets the text of the full screen.                                                                                            |
| `terminal.waitForIdle(ms)`               | Waits until the program gives no output for `ms` (default: 1000).                                                                                                                        |
| `terminal.waitForExit()`                 | Waits until the program stops. Resolves with the exit code.                                                                                                                              |
| `terminal.waitFor({ text, idle, exit })` | Waits for the first of these events and resolves with its name: `'text'`, `'idle'` or `'exit'`.                                                                                          |
| `terminal.find(pattern)`                 | Waits for a text and resolves with its rectangle: a target for `cast.zoomTo`, `cast.spotlight` and `cast.underline`. `{ last: true }` gives the last match. The text must be in one row. |
| `terminal.text()`                        | The text on the screen now.                                                                                                                                                              |

All waits take `{ timeout }`. The default is the `timeout` of the script (10 s): give a long
timeout to a wait for a slow program. For a replay, the time limit is in the time of the
video, so a slow `frame-perfect` recording does not end the wait. A wait that fails shows the
last rows of the screen.

Rules:

- Wait in `setup` until the program is ready for its first key. Then call
  `terminal.waitForIdle()` one time: a program can drop the keys that come while it draws
  its first screen.
- After each command, wait for its result before the next key: `waitForText` for a known
  text, `waitForIdle` for output of unknown length.
- A wait is a step of the recording. The video shows it, `cast.cut(fn)` removes it and
  `cast.speed(rate, fn)` plays it faster.
- A program that blinks or animates while it waits for the user is never idle. Wait for the
  text that it shows then.
- `terminal.find` gives a rectangle of the screen now. Call it immediately before the call
  that uses it, because the text moves when the screen scrolls.

## A page beside the terminal

```ts
export default defineScreencast({
  name: 'agent',
  url: 'http://localhost:5173',
  terminal: { command: 'claude', cwd: '../my-app', side: 'left', size: 0.5 },

  async setup({ terminal }) {
    await terminal!.app.getByRole('heading', { name: 'Tasks' }).waitFor();
  },

  async run(cast) {
    const { terminal } = cast;
    await cast.click(terminal.app.getByRole('button', { name: 'Add' }));
    await cast.click(terminal.locator);
    await cast.type('ls');
  },
});
```

- The page is in a frame. Make all its targets from `terminal.app`, which is a Playwright
  frame locator: `terminal.app.getByRole(...)`. A locator of `cast.page` does not find them.
- Do not call `cast.goto` or `cast.newTab`: they leave the page of the terminal. To open
  another URL in the frame, click a link of the page.
- A click in the page moves the keyboard focus to the page. Before the next key for the
  program, click the terminal (`cast.click(terminal.locator)`) or call `terminal.focus()`.
- `terminal.locator` is the pane of the terminal: a target for `cast.zoomTo` and
  `cast.spotlight`.
- The page has the same origin as its URL, so logins and cookies work. A page that refuses
  to be in a frame is also shown.
- Record only a page that you trust beside a program. The terminal page has the origin of
  that page, so the scripts of that page can send input to the program.
- Each pane has half of the viewport by default. Make sure that the app is usable at that
  width, or change `terminal.size` and `terminal.side`.

## A coding agent

An agent session is not the same two times. Write the script so that it does not depend on
the exact output:

```ts
await cast.type('Add a dark mode toggle to the header of the page.');
await cast.press('Enter');
await cast.speed(3, async () => {
  const events = { text: 'Do you want to proceed?', idle: 2500 };
  while ((await terminal.waitFor(events, { timeout: 180_000 })) === 'text') {
    await cast.wait(1500);
    await cast.press('Enter');
    await cast.wait(1500);
  }
});
```

- The agent shows activity while it works, so `idle` tells you when it is done. But it
  blinks while it waits for an answer to a question, and it is not idle then: wait for the
  text of the question and for the idle time together, as the example does.
- Read the question with `terminal.text()` before you answer, and agree only to what the
  user accepts. Give the agent the permissions that the task needs with its own options,
  so that it asks few questions.
- Answer the start screens (trust in the folder, login) in `setup`.
- Find the result in the page by its role or its place, not by a class name: the script
  does not know the markup that the agent writes.
- Run the agent on a copy of the project, and make the copy again before each recording.
- Use `cast.speed` for the time that the agent works. The viewer sees that time passes, and
  the video stays short.

## Record once, render many times

Each recording saves the session of the terminal as `.autokast/<name>/terminal.cast`, an
asciicast file. `terminal.replay` plays a file in the place of the program. The output comes
at its recorded times. At each key of the recording, the replay waits for the key of the
script, so the same script records and replays. The file has a marker at the start of the
video: the output before it plays while `setup` runs, and the rest starts with the video.

```sh
npx autokast record agent.ts --no-render             # a real session
cp .autokast/agent/terminal.cast agent.cast          # keep a good one
npx autokast record agent.ts --set terminal.replay=agent.cast --set capture.mode=frame-perfect
```

- Copy the file out of the session directory: the next recording writes it again.
- Use a replay to adjust the camera, the waits and the look without a new run of the
  program, and for the final `frame-perfect` recording.
- Keep the text that the script types the same. A changed text gives a warning, and the
  output no longer agrees with what the video shows as typed.
- A replay does not run the program. Beside a page, the page does not change: record a
  program with effects on a page live.
- A replay uses the columns and rows of the file, and selects the font size that shows them
  all. Keep the viewport and the `terminal` options of the recording.
- A file of `asciinema rec` plays too. It has no start marker, so it starts with the video:
  do not wait for the terminal in `setup`. It has keys only when recorded with `--stdin`:
  for a file without keys, do not type in the script.

## Capture mode

- Record a live program in `realtime` mode. The program runs in real time, and the page
  clock of `frame-perfect` mode does not control it.
- `frame-perfect` with a live program alone keeps the pace of the program, but the
  recording takes longer. Beside a page, the program looks faster than it is, and the
  recording prints a warning.
- A replay is exact in `frame-perfect` mode: use it for the final recording of a terminal
  alone.

## Look

- A terminal alone: use a viewport of 960x540 with the default font size, so that the text
  is large in the video. For a full-screen program that needs more columns, use 1280x720.
- Hide the mouse cursor in a terminal alone: `render: { cursor: { visible: false } }`.
- `frame.chrome: 'window'` with `frame.chromeTheme: 'dark'` and a `frame.title` gives the
  terminal a title bar.
- `terminal.theme` is `dark` (default) or `light`, or an object of colors such as
  `{ background: '#1e1e2e', green: '#a6e3a1' }`. Without `terminal.theme`, the terminal
  follows the `colorScheme` of the script.
- `terminal.fontSize` (default: 14) sets the number of columns and rows: a larger font gives
  fewer columns. A program that draws boxes needs a font with those characters: the default
  font stack works.
- Zooms need sharp text: for a `close` zoom, record with `deviceScaleFactor: 3`.

## Problems

| Symptom                                                                        | Fix                                                                                                      |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `needs the node-pty package`                                                   | `npm install --save-dev node-pty`.                                                                       |
| `The node-pty package ... did not load`                                        | Its build failed. Install it again with a compiler, or install `@lydell/node-pty`.                       |
| `The terminal did not stay without output`                                     | The program blinks or animates. Wait for a text, or use `terminal.waitFor({ text, idle })`.              |
| The first keys do not arrive                                                   | The program was not ready. Wait for its first screen, then `terminal.waitForIdle()`, in `setup`.         |
| Keys go to the page, not to the program                                        | A click moved the focus. Click `terminal.locator` or call `terminal.focus()`.                            |
| `did not load beside the terminal`                                             | The server of the `url` does not run.                                                                    |
| `has no start marker`                                                          | The file is not from autokast, so it starts with the video. Do not wait for the terminal in `setup`.     |
| A locator of the page times out                                                | It comes from `cast.page`. Make it from `terminal.app`.                                                  |
| Warning: `The input of the script was not the input of the terminal recording` | The script changed after the recording of the file. Record the program again, or restore the typed text. |
| The text of the terminal is small                                              | Use a smaller viewport, a larger `terminal.fontSize`, or a zoom on `terminal.locator`.                   |
