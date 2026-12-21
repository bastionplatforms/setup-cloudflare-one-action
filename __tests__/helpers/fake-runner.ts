import type { CommandOptions, CommandResult, CommandRunner } from '../../src/lib/exec.js';

export interface RecordedCommand {
  readonly commandLine: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly options: CommandOptions | undefined;
}

export interface StubResponse {
  /** Substring or pattern matched against the full command line. */
  readonly match: string | RegExp;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

export interface FakeRunner {
  readonly runner: CommandRunner;
  readonly calls: RecordedCommand[];
  /** Command lines in order, handy for a single readable assertion. */
  readonly commandLines: () => string[];
  readonly findCall: (pattern: string | RegExp) => RecordedCommand | undefined;
}

function matches(commandLine: string, match: string | RegExp): boolean {
  return typeof match === 'string' ? commandLine.includes(match) : match.test(commandLine);
}

/**
 * Records every command and replies from a scripted list.
 *
 * Later stubs win, so a test can register a broad default and then override it
 * for one specific command.
 */
export function createFakeRunner(responses: readonly StubResponse[] = []): FakeRunner {
  const calls: RecordedCommand[] = [];

  const runner: CommandRunner = (command, args, options) => {
    const commandLine = [command, ...args].join(' ');
    calls.push({ commandLine, command, args: [...args], options });

    const stub = [...responses]
      .reverse()
      .find((candidate) => matches(commandLine, candidate.match));
    const result: CommandResult = {
      exitCode: stub?.exitCode ?? 0,
      stdout: stub?.stdout ?? '',
      stderr: stub?.stderr ?? '',
    };

    if (result.exitCode !== 0 && options?.ignoreReturnCode !== true) {
      return Promise.reject(
        new Error(`The process '${command}' failed with exit code ${result.exitCode}`),
      );
    }

    return Promise.resolve(result);
  };

  return {
    runner,
    calls,
    commandLines: () => calls.map((call) => call.commandLine),
    findCall: (pattern) => calls.find((call) => matches(call.commandLine, pattern)),
  };
}
