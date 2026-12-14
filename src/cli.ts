#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { contactSheet, describeSession } from './inspect.ts';
import { recordScreencast } from './record/index.ts';
import { musicOptions, soundOptions } from './render/defaults.ts';
import { render, renderFrame } from './render/index.ts';
import { narrationLines } from './render/narration.ts';
import { loadSession } from './session.ts';
import type { PresetName, RenderOptions, ScreencastDefinition, Size } from './types.ts';

const HELP = `autokast - automated, polished screencasts of web apps

Usage:
  autokast record <script> [options]     Record a screencast script, then render it
  autokast render <session> [options]    Render a recorded session again
  autokast frame <session> --at <sec>    Render one still frame (PNG)
  autokast inspect <session|video>       Print the timeline and write a contact sheet
  autokast narration <session>           Print the captions as lines to read for a voice file

Common options:
  -o, --out <file>        Output file (.mp4, .webm, .gif; .png for frame and inspect;
                          a text file for narration)
      --config <file>     JSON file with render options
      --set <key=value>   Set one option by path, e.g. --set zoom.maxScale=2.5 (repeatable)
      --preset <name>     Render preset: plain, focus, showcase, glide or studio (other options
                          override it)
      --preview           Fast render: half size, 30 fps, draft quality
      --size <WxH>        Output size, e.g. 1920x1080
      --vertical          Vertical video: the long side of the size is vertical (1080x1920);
                          record also turns the viewport (720x1280)
      --voice             A voice says the captions (needs ELEVENLABS_API_KEY)
      --voice-file <file> Your voice says the captions: an audio file in which you read
                          the lines of "narration" (needs ELEVENLABS_API_KEY)
      --music <m>         Music behind the video: an audio file, or a description of the
                          music for ElevenLabs (needs ELEVENLABS_API_KEY and a paid plan)
      --sounds            A sound for each click and each key
      --fps <n>           Output frame rate
      --background <b>    Background: a preset name, an image file or a CSS color
      --padding <n>       Space around the window: below 1 a fraction of the short side, else pixels
      --range <a:b>       Render only this output time range, in seconds

record options:
      --session <dir>     Session directory (default: .autokast/<name>)
      --no-render         Record only
      --headed            Show the browser window

inspect options:
      --every <sec>       Time between tiles (default: fits 16 tiles)
      --from <sec>        Start time
      --to <sec>          End time
      --cols <n>          Columns (default: 4; 8 for a vertical video)
      --tile-width <px>   Width of one tile (default: 480; 270 for a vertical video)

For record, --set applies to the screencast definition (render options are under "render.").
For render, frame and inspect, --set applies to the render options.
`;

/**
 * Sets a value in a nested object by a dotted path.
 */
function setPath(target: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (typeof node[part] !== 'object' || node[part] === null) {
      node[part] = {};
    }
    node = node[part] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]] = value;
}

/**
 * Applies `key=value` pairs. Values are parsed as JSON when possible.
 */
function applySets(target: Record<string, unknown>, sets: string[]): void {
  for (const entry of sets) {
    const index = entry.indexOf('=');
    if (index < 1) {
      throw new Error(`Invalid --set "${entry}". Use key=value, e.g. --set cursor.size=2`);
    }
    const raw = entry.slice(index + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // A plain string.
    }
    setPath(target, entry.slice(0, index), value);
  }
}

function parseSize(text: string): Size {
  const match = /^(\d+)x(\d+)$/.exec(text);
  if (!match) {
    throw new Error(`Invalid --size "${text}". Use WIDTHxHEIGHT, e.g. 1920x1080`);
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

type Flags = ReturnType<typeof parseFlags>['values'];

function parseFlags(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      config: { type: 'string' },
      set: { type: 'string', multiple: true },
      preset: { type: 'string' },
      preview: { type: 'boolean' },
      size: { type: 'string' },
      vertical: { type: 'boolean' },
      voice: { type: 'boolean' },
      'voice-file': { type: 'string' },
      music: { type: 'string' },
      sounds: { type: 'boolean' },
      fps: { type: 'string' },
      background: { type: 'string' },
      padding: { type: 'string' },
      range: { type: 'string' },
      session: { type: 'string' },
      'no-render': { type: 'boolean' },
      headed: { type: 'boolean' },
      at: { type: 'string' },
      every: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      cols: { type: 'string' },
      'tile-width': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
}

/**
 * Builds render options from the command line flags.
 */
async function renderOptions(flags: Flags, sets: string[]): Promise<RenderOptions> {
  const options: RenderOptions = flags.config
    ? JSON.parse(await readFile(flags.config, 'utf8'))
    : {};
  applySets(options as Record<string, unknown>, sets);
  if (flags.preset) {
    options.preset = flags.preset as PresetName;
  }
  if (flags.size) {
    options.size = parseSize(flags.size);
  }
  if (flags.vertical) {
    options.vertical = true;
  }
  if (flags.voice) {
    options.voice = { ...options.voice, enabled: true };
  }
  if (flags['voice-file']) {
    options.voice = { ...options.voice, file: flags['voice-file'] };
  }
  if (flags.music) {
    options.music = { ...musicOptions(options.music), ...musicOptions(flags.music) };
  }
  if (flags.sounds) {
    options.sounds = { ...soundOptions(options.sounds), enabled: true };
  }
  if (flags.fps) {
    options.fps = Number(flags.fps);
  }
  if (flags.background) {
    options.background = flags.background;
  }
  if (flags.padding !== undefined) {
    const padding = Number(flags.padding);
    if (flags.padding === '' || !(padding >= 0 && Number.isFinite(padding))) {
      throw new Error(`Invalid --padding "${flags.padding}". Use a number, e.g. 0.12 or 96`);
    }
    options.frame = { ...options.frame, padding };
  }
  if (flags.range) {
    const [start, end] = flags.range.split(':');
    options.range = {
      start: start ? Number(start) * 1000 : undefined,
      end: end ? Number(end) * 1000 : undefined,
    };
  }
  if (flags.out) {
    options.output = flags.out;
  }
  return options;
}

/**
 * Halves the output size and the frame rate for a fast render.
 */
function applyPreview(options: RenderOptions, base?: RenderOptions): void {
  const size = options.size ?? base?.size ?? { width: 1920, height: 1080 };
  options.size = {
    width: Math.round(size.width / 4) * 2,
    height: Math.round(size.height / 4) * 2,
  };
  options.fps = 30;
  options.encode = { ...options.encode, quality: 'draft' };
}

function progress(label: string): (done: number, total: number) => void {
  let last = -1;
  return (done, total) => {
    const percent = Math.floor((done / total) * 100);
    const step = process.stderr.isTTY ? 1 : 10;
    if (percent === last || percent % step !== 0) {
      return;
    }
    last = percent;
    if (process.stderr.isTTY) {
      process.stderr.write(`\r${label} ${percent}%`);
      if (percent === 100) {
        process.stderr.write('\n');
      }
    } else {
      process.stderr.write(`${label} ${percent}%\n`);
    }
  };
}

async function loadDefinition(script: string): Promise<ScreencastDefinition> {
  const module = await import(pathToFileURL(path.resolve(script)).href);
  const definition = module.default as ScreencastDefinition | undefined;
  if (!definition || typeof definition.run !== 'function') {
    throw new Error(
      `"${script}" must default-export a screencast: export default defineScreencast({ url, run })`,
    );
  }
  return definition;
}

async function commandRecord(positionals: string[], flags: Flags): Promise<void> {
  const script = positionals[0];
  if (!script) {
    throw new Error('Usage: autokast record <script>');
  }
  const definition = await loadDefinition(script);
  const overrides: Record<string, unknown> = {};
  applySets(overrides, flags.set ?? []);
  if (flags.session) {
    overrides.sessionDir = flags.session;
  }
  if (flags.headed) {
    setPath(overrides, 'browser.headless', false);
  }
  if (flags.vertical) {
    overrides.vertical = true;
  }
  if (flags['voice-file']) {
    // The recording needs the voice file too: it gives each caption the time of its speech.
    setPath(overrides, 'render.voice.file', flags['voice-file']);
  }
  process.stderr.write(`Recording ${definition.name ?? script}...\n`);
  const recorded = await recordScreencast(definition, overrides);
  const { duration, frames, deviceScaleFactor } = recorded.session;
  const seconds = (duration / 1000).toFixed(1);
  console.log(
    `Session: ${recorded.dir} (${seconds}s, ${frames.length} frames, captured at ${deviceScaleFactor}x)`,
  );
  for (const warning of recorded.warnings) console.error(`autokast: warning: ${warning}`);
  if (flags['no-render']) {
    return;
  }
  const options = await renderOptions(flags, []);
  if (flags.preview) {
    applyPreview(options, recorded.session.render);
  }
  options.onProgress = progress('Rendering');
  const result = await recorded.render(options);
  printResult(result);
}

async function commandRender(positionals: string[], flags: Flags): Promise<void> {
  const dir = positionals[0];
  if (!dir) {
    throw new Error('Usage: autokast render <session>');
  }
  const session = await loadSession(dir);
  const options = await renderOptions(flags, flags.set ?? []);
  if (flags.preview) {
    applyPreview(options, session.render);
  }
  options.onProgress = progress('Rendering');
  printResult(await render(dir, options));
}

function printResult(result: Awaited<ReturnType<typeof render>>): void {
  const seconds = (result.duration / 1000).toFixed(1);
  const { width, height } = result.size;
  console.log(`Video: ${result.output} (${seconds}s, ${width}x${height} @ ${result.fps} fps)`);
  for (const warning of result.warnings) console.error(`autokast: warning: ${warning}`);
}

async function commandFrame(positionals: string[], flags: Flags): Promise<void> {
  const dir = positionals[0];
  if (!dir || flags.at === undefined) {
    throw new Error('Usage: autokast frame <session> --at <seconds> [-o frame.png]');
  }
  const options = await renderOptions(flags, flags.set ?? []);
  const out = flags.out ?? `frame-${flags.at}s.png`;
  delete options.output;
  const png = await renderFrame(dir, Number(flags.at) * 1000, options);
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, png);
  console.log(`Frame: ${out}`);
}

async function commandInspect(positionals: string[], flags: Flags): Promise<void> {
  const source = positionals[0];
  if (!source) {
    throw new Error('Usage: autokast inspect <session|video> [-o sheet.png]');
  }
  const options = await renderOptions(flags, flags.set ?? []);
  const out = flags.out ?? 'contact-sheet.png';
  delete options.output;
  const isVideo = /\.(mp4|webm|gif|mov|mkv)$/i.test(source);
  if (!isVideo) {
    console.log(describeSession(await loadSession(source), options));
  }
  const sheet = await contactSheet(source, {
    out,
    every: flags.every ? Number(flags.every) * 1000 : undefined,
    from: flags.from ? Number(flags.from) * 1000 : undefined,
    to: flags.to ? Number(flags.to) * 1000 : undefined,
    columns: flags.cols ? Number(flags.cols) : undefined,
    tileWidth: flags['tile-width'] ? Number(flags['tile-width']) : undefined,
    render: options,
  });
  console.log(
    `Contact sheet: ${sheet.out} (${sheet.tiles} tiles, one every ${sheet.every / 1000}s)`,
  );
}

async function commandNarration(positionals: string[], flags: Flags): Promise<void> {
  const dir = positionals[0];
  if (!dir) {
    throw new Error('Usage: autokast narration <session> [-o narration.txt]');
  }
  const lines = narrationLines(await loadSession(dir));
  const text = lines.map((line, i) => `${i + 1}. ${line}\n`).join('\n');
  if (!flags.out) {
    process.stdout.write(text);
    return;
  }
  await mkdir(path.dirname(path.resolve(flags.out)), { recursive: true });
  await writeFile(flags.out, text);
  console.log(`Narration: ${flags.out} (${lines.length} lines)`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }
  const { values, positionals } = parseFlags(rest);
  if (values.help) {
    console.log(HELP);
    return;
  }
  const commands: Record<string, (positionals: string[], flags: Flags) => Promise<void>> = {
    record: commandRecord,
    render: commandRender,
    frame: commandFrame,
    inspect: commandInspect,
    narration: commandNarration,
  };
  const run = commands[command];
  if (!run) {
    throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
  await run(positionals, values);
}

main().catch((error: Error) => {
  const [summary, ...details] = error.message.split('\n');
  console.error(`autokast: ${error.message}`);
  if (details.length > 3) {
    console.error(`\nautokast: ${summary}`);
  }
  process.exitCode = 1;
});
