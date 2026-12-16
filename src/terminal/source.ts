import { START_MARKER, type CastEvent } from './asciicast.ts';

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
  /**
   * Stops and starts the output again, while the terminal has much output to show.
   */
  pause(): void;
  resume(): void;
  kill(): void;
}

export interface ProgramOptions {
  command?: string | string[];
  cwd: string;
  env: Record<string, string>;
}

interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
}

interface PtyModule {
  spawn(
    file: string,
    args: string[] | string,
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): Pty;
}

/**
 * Time for a program to stop after the hangup signal, in milliseconds.
 */
const KILL_GRACE = 2000;

const PTY_PACKAGES = ['node-pty', '@lydell/node-pty', '@homebridge/node-pty-prebuilt-multiarch'];

async function loadPty(): Promise<PtyModule> {
  let failure: unknown;
  for (const name of PTY_PACKAGES) {
    try {
      const module = (await import(name)) as PtyModule & { default?: PtyModule };
      return module.default ?? module;
    } catch (error) {
      // The next package can be there. A package that is there but does not load says why.
      if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') {
        failure ??= error;
      }
    }
  }
  if (failure) {
    throw new Error(
      `The node-pty package, which the terminal option needs to run a program, did not ` +
        `load: ${failure instanceof Error ? failure.message : String(failure)}. Install it ` +
        `again with the build tools that it needs, or install @lydell/node-pty, which has ` +
        `prebuilt binaries.`,
      { cause: failure },
    );
  }
  throw new Error(
    `The terminal option needs the node-pty package to run a program, and it is not ` +
      `installed. Run: npm install --save-dev node-pty`,
  );
}

/**
 * The file and arguments to start: a list as it is, a string through the system shell as
 * `child_process.exec` runs it, and the shell of the user without a command. On Windows,
 * the arguments of a string are one command line, which keeps the quotes of the command.
 */
export function commandLine(
  command: string | string[] | undefined,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): { file: string; args: string[] | string } {
  if (Array.isArray(command)) {
    return { file: command[0], args: command.slice(1) };
  }
  if (platform === 'win32') {
    return command === undefined
      ? { file: 'powershell.exe', args: [] }
      : { file: env.ComSpec ?? 'cmd.exe', args: `/d /s /c "${command}"` };
  }
  return command === undefined
    ? { file: env.SHELL ?? '/bin/sh', args: [] }
    : { file: '/bin/sh', args: ['-c', command] };
}

/**
 * A program in a pseudoterminal.
 */
export class ProgramSource implements Source {
  readonly live = true;
  private readonly options: ProgramOptions;
  private pty?: Pty;
  private exited = false;
  private killer?: NodeJS.Timeout;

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
        `The terminal could not start ${JSON.stringify([file].concat(args).join(' '))} in ` +
          `"${this.options.cwd}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.pty.onData(listeners.data);
    this.pty.onExit(({ exitCode, signal }) => {
      this.exited = true;
      clearTimeout(this.killer);
      // A program that a signal stopped has the exit code that a shell gives it.
      listeners.exit(signal ? 128 + signal : exitCode);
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

  pause(): void {
    if (!this.exited) {
      this.pty?.pause();
    }
  }

  resume(): void {
    if (!this.exited) {
      this.pty?.resume();
    }
  }

  kill(): void {
    const { pty } = this;
    if (!pty || this.exited || this.killer) {
      return;
    }
    try {
      pty.kill();
    } catch {
      // The program is gone.
    }
    if (process.platform === 'win32') {
      return;
    }
    // A program can ignore the hangup signal: it would run on and keep Node alive.
    this.killer = setTimeout(() => {
      try {
        // The program leads its process group: the programs that it started stop too.
        process.kill(-pty.pid, 'SIGKILL');
      } catch {
        // The program is gone.
      }
    }, KILL_GRACE);
  }
}

const SLICE = 200;

/**
 * Plays a terminal recording as a program would run: the output comes at its recorded
 * times, and at an input of the recording, the output waits until the script gives input.
 * Thus the script that made a recording also plays it. The start marker of the recording
 * waits for the start of the video. A recording without that marker, such as a file of
 * asciinema, starts with the video.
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
  /**
   * True while a recording without a start marker waits for the start of the video.
   */
  held = false;
  private readonly events: CastEvent[];
  private readonly clock: TerminalClock;
  private input = '';
  private wake?: () => void;
  private begun = false;
  private killed = false;

  constructor(events: CastEvent[], clock: TerminalClock) {
    this.events = events;
    this.clock = clock;
  }

  async start(size: { cols: number; rows: number }, listeners: SourceListeners): Promise<void> {
    void this.play(listeners).catch(() => {});
  }

  /**
   * The video starts: the replay continues from the start marker of the recording.
   */
  begin(): void {
    this.begun = true;
    this.wake?.();
  }

  private async play(listeners: SourceListeners): Promise<void> {
    const start = this.events.findIndex(
      (event) => event.type === 'm' && event.data === START_MARKER,
    );
    if (start < 0) {
      this.held = true;
      await this.until(() => this.begun);
      this.held = false;
    }
    let due = this.clock.now();
    let last = 0;
    for (const [index, event] of this.events.entries()) {
      if (event.type === 'i') {
        await this.take(event.data);
        due = this.clock.now();
      } else if (index === start) {
        await this.until(() => this.begun);
        due = this.clock.now();
      } else if (event.type === 'o') {
        due += event.t - last;
        // The output of `setup` that is left when the video starts comes at once.
        await this.sleep(due, () => index < start && this.begun);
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
   * Waits until the clock is at `due`, in short parts so that `stop` and `kill` end it.
   */
  private async sleep(due: number, stop: () => boolean): Promise<void> {
    for (;;) {
      const left = due - this.clock.now();
      if (!(left > 0) || this.killed || stop()) {
        return;
      }
      await this.clock.sleep(Math.min(left, SLICE));
    }
  }

  private async until(done: () => boolean): Promise<void> {
    while (!done() && !this.killed) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  /**
   * Waits until the script gave as much input as `expected`, and removes it.
   */
  private async take(expected: string): Promise<void> {
    this.waiting = expected;
    await this.until(() => this.input.length >= expected.length);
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

  pause(): void {}

  resume(): void {}

  kill(): void {
    this.killed = true;
    this.wake?.();
  }
}
