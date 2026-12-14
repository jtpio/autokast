import type { CastEvent } from './asciicast.ts';

/**
 * Time and waits of a terminal, in milliseconds since its program started.
 */
export interface TerminalClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface SourceListeners {
  data(chunk: string): void;
  exit(code: number): void;
}

/**
 * What a terminal shows: a program, or the recording of one.
 */
export interface Source {
  /**
   * True when the output comes at the pace of the real clock, not of the terminal clock.
   */
  readonly live: boolean;
  start(size: { cols: number; rows: number }, listeners: SourceListeners): Promise<void>;
  /**
   * Takes input for the program. `user` is false for the reports of the terminal.
   */
  write(data: string | Buffer, user: boolean): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface ProgramOptions {
  command?: string | string[];
  cwd: string;
  env: Record<string, string>;
}

interface Pty {
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): Pty;
}

const PTY_PACKAGES = ['node-pty', '@lydell/node-pty', '@homebridge/node-pty-prebuilt-multiarch'];

async function loadPty(): Promise<PtyModule> {
  for (const name of PTY_PACKAGES) {
    try {
      const module = (await import(name)) as PtyModule & { default?: PtyModule };
      return module.default ?? module;
    } catch {
      // The next package can be there.
    }
  }
  throw new Error(
    `The terminal option needs the node-pty package to run a program, and it is not ` +
      `installed. Run: npm install --save-dev node-pty`,
  );
}

/**
 * The file and arguments to start: a list as it is, a string through the shell, and the
 * shell itself without a command.
 */
export function commandLine(
  command: string | string[] | undefined,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): { file: string; args: string[] } {
  if (Array.isArray(command)) {
    return { file: command[0], args: command.slice(1) };
  }
  if (platform === 'win32') {
    return command === undefined
      ? { file: 'powershell.exe', args: [] }
      : { file: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
  const shell = env.SHELL ?? '/bin/sh';
  return command === undefined ? { file: shell, args: [] } : { file: shell, args: ['-c', command] };
}

/**
 * A program in a pseudoterminal.
 */
export class ProgramSource implements Source {
  readonly live = true;
  private readonly options: ProgramOptions;
  private pty?: Pty;
  private exited = false;

  constructor(options: ProgramOptions) {
    this.options = options;
  }

  async start(size: { cols: number; rows: number }, listeners: SourceListeners): Promise<void> {
    const { spawn } = await loadPty();
    const { file, args } = commandLine(this.options.command);
    try {
      this.pty = spawn(file, args, {
        name: 'xterm-256color',
        cols: size.cols,
        rows: size.rows,
        cwd: this.options.cwd,
        env: this.options.env,
      });
    } catch (error) {
      throw new Error(
        `The terminal could not start ${JSON.stringify([file, ...args].join(' '))} in ` +
          `"${this.options.cwd}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.pty.onData(listeners.data);
    this.pty.onExit(({ exitCode }) => {
      this.exited = true;
      listeners.exit(exitCode);
    });
  }

  write(data: string | Buffer): void {
    if (!this.exited) {
      this.pty?.write(data);
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.exited) {
      this.pty?.resize(cols, rows);
    }
  }

  kill(): void {
    if (!this.exited) {
      try {
        this.pty?.kill();
      } catch {
        // The program is gone.
      }
    }
  }
}

/**
 * Plays a terminal recording as a program would run: the output comes at its recorded
 * times, and at an input of the recording, the output waits until the script gives input.
 * Thus the script that made a recording also plays it.
 */
export class ReplaySource implements Source {
  readonly live = false;
  /**
   * Inputs of the script that were not the input of the recording.
   */
  readonly mismatches: Array<{ expected: string; got: string }> = [];
  /**
   * The input of the recording that the replay waits for now.
   */
  waiting?: string;
  private readonly events: CastEvent[];
  private readonly clock: TerminalClock;
  private input = '';
  private wake?: () => void;
  private killed = false;

  constructor(events: CastEvent[], clock: TerminalClock) {
    this.events = events;
    this.clock = clock;
  }

  async start(size: { cols: number; rows: number }, listeners: SourceListeners): Promise<void> {
    void this.play(listeners).catch(() => {});
  }

  private async play(listeners: SourceListeners): Promise<void> {
    let due = this.clock.now();
    let last = 0;
    for (const event of this.events) {
      if (event.type === 'i') {
        await this.take(event.data);
        due = this.clock.now();
      } else {
        due += event.t - last;
        await this.clock.sleep(due - this.clock.now());
        if (this.killed) {
          return;
        }
        listeners.data(event.data);
      }
      last = event.t;
    }
    if (!this.killed) {
      listeners.exit(0);
    }
  }

  /**
   * Waits until the script gave as much input as `expected`, and removes it.
   */
  private async take(expected: string): Promise<void> {
    this.waiting = expected;
    while (this.input.length < expected.length && !this.killed) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    this.waiting = undefined;
    const got = this.input.slice(0, expected.length);
    this.input = this.input.slice(expected.length);
    if (got !== expected && !this.killed) {
      this.mismatches.push({ expected, got });
    }
  }

  write(data: string | Buffer, user: boolean): void {
    if (user) {
      this.input += data.toString();
      this.wake?.();
    }
  }

  resize(): void {}

  kill(): void {
    this.killed = true;
    this.wake?.();
  }
}
