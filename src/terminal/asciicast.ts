import { readFile, writeFile } from 'node:fs/promises';

/**
 * Label of the marker at the start of the video: what comes before it is from `setup`.
 */
export const START_MARKER = 'autokast:start';

/**
 * One event of a terminal recording: output of the program (`o`), input of the user (`i`)
 * or a marker with its label (`m`), at `t` milliseconds after the program started.
 */
export interface CastEvent {
  t: number;
  type: 'o' | 'i' | 'm';
  data: string;
}

/**
 * A terminal recording: the size of the terminal in cells, and its events in time order.
 */
export interface CastFile {
  cols: number;
  rows: number;
  events: CastEvent[];
}

/**
 * Parses an asciicast file, version 2 (absolute times) or 3 (time since the event before).
 * Events other than output, input and markers, such as resizes, are ignored.
 */
export function parseCast(text: string, file = 'the asciicast file'): CastFile {
  const lines = text.split('\n').filter((line) => line.trim() && !line.startsWith('#'));
  let header: { version?: number; width?: number; height?: number; term?: unknown };
  try {
    header = JSON.parse(lines[0] ?? '');
  } catch {
    throw new Error(`${file} is not an asciicast file: its first line is not a JSON header.`);
  }
  const { version } = header;
  if (version !== 2 && version !== 3) {
    throw new Error(
      `${file} has asciicast version ${JSON.stringify(version)}: only versions 2 and 3 are supported.`,
    );
  }
  const term = (header.term ?? {}) as { cols?: number; rows?: number };
  const cols = version === 2 ? header.width : term.cols;
  const rows = version === 2 ? header.height : term.rows;
  if (!(Number(cols) > 0 && Number(rows) > 0)) {
    throw new Error(`${file} does not give the size of the terminal in its header.`);
  }
  const events: CastEvent[] = [];
  let clock = 0;
  for (const line of lines.slice(1)) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error(`${file} has a line that is not JSON: ${line.slice(0, 60)}`);
    }
    if (!Array.isArray(event) || typeof event[0] !== 'number') {
      continue;
    }
    const [time, type, data] = event as [number, unknown, unknown];
    clock = version === 3 ? clock + time * 1000 : time * 1000;
    if ((type === 'o' || type === 'i' || type === 'm') && typeof data === 'string') {
      events.push({ t: clock, type, data });
    }
  }
  return { cols: Number(cols), rows: Number(rows), events };
}

export async function readCast(file: string): Promise<CastFile> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new Error(`The terminal recording "${file}" (terminal.replay) does not exist.`);
  }
  return parseCast(text, `"${file}"`);
}

/**
 * Formats a recording as an asciicast version 2 file, which asciinema and its players read.
 */
export function formatCast(cast: CastFile, timestamp = Date.now()): string {
  const header = {
    version: 2,
    width: cast.cols,
    height: cast.rows,
    timestamp: Math.round(timestamp / 1000),
    env: { TERM: 'xterm-256color' },
  };
  const events = [...cast.events].sort((a, b) => a.t - b.t);
  const lines = events.map((event) =>
    JSON.stringify([Math.round(event.t) / 1000, event.type, event.data]),
  );
  return [JSON.stringify(header), ...lines].join('\n') + '\n';
}

export async function writeCast(file: string, cast: CastFile): Promise<void> {
  await writeFile(file, formatCast(cast));
}
