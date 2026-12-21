import { spawn } from 'node:child_process';

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandOptions {
  /** Resolve instead of throwing when the command exits non-zero. */
  readonly ignoreReturnCode?: boolean;
  /** Keep the command's output out of the workflow log. */
  readonly silent?: boolean;
  /** Kill the process and reject once it has run this long. */
  readonly timeoutMs?: number;
}

/** How long a timed-out process gets to exit after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 5000;

/** Launches a process. Tests substitute their own implementation. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandOptions,
) => Promise<CommandResult>;

/**
 * Default runner. Echoes the command and its output to the log unless
 * `silent`, and rejects if the process cannot be started.
 */
export const runCommand: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const { silent = false, ignoreReturnCode = false, timeoutMs } = options;
    if (!silent) {
      process.stdout.write(`[command]${[command, ...args].join(' ')}\n`);
    }

    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      if (!silent) {
        process.stdout.write(chunk);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      if (!silent) {
        process.stderr.write(chunk);
      }
    });

    let timedOut = false;
    const timers: NodeJS.Timeout[] = [];
    if (timeoutMs !== undefined) {
      timers.push(
        setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          timers.push(setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS));
        }, timeoutMs),
      );
    }
    const settle = (): void => {
      timers.forEach(clearTimeout);
    };

    child.on('error', (error) => {
      settle();
      reject(error);
    });

    // A timed-out process can leave a grandchild holding its pipes open, so
    // that case settles on `exit` rather than waiting for `close`.
    child.on('exit', () => {
      if (timedOut) {
        settle();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(new Error(`The process '${command}' timed out after ${String(timeoutMs)}ms`));
      }
    });

    child.on('close', (code) => {
      settle();
      if (timedOut) {
        return;
      }
      const exitCode = code ?? 1;
      if (exitCode !== 0 && !ignoreReturnCode) {
        reject(new Error(`The process '${command}' failed with exit code ${String(exitCode)}`));
        return;
      }
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });

/** True when the effective uid is 0. */
export function isRoot(): boolean {
  return process.getuid?.() === 0;
}

/**
 * Prefixes a command with `sudo -n` unless already root. `-n` fails rather
 * than blocking on a password prompt.
 */
export function elevate(
  command: string,
  args: readonly string[],
): { command: string; args: readonly string[] } {
  if (isRoot()) {
    return { command, args };
  }

  return { command: 'sudo', args: ['-n', command, ...args] };
}

/** Runs a command as root. */
export async function runElevated(
  runner: CommandRunner,
  command: string,
  args: readonly string[],
  options?: CommandOptions,
): Promise<CommandResult> {
  const elevated = elevate(command, args);
  return runner(elevated.command, elevated.args, options);
}
