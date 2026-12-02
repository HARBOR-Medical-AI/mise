/** Tests for explicit, surface-mediated CUBE elevation. */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';
import type { CommandEnvelope } from '@fnndsc/cumin';
import type { Surface } from '../src/core/surface.js';

const mockElevationRun = jest.fn();
jest.unstable_mockModule('@fnndsc/chili/commands/connect/elevation.js', () => ({
  elevation_run: mockElevationRun,
}));
cuminMock_install(() => ({
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => ({
    status: 'error', rendered, renderedErr,
  }),
}));

const { sudoCommand_run, authorizationFailure_is, sudoHint_build } = await import('../src/core/elevation.js');
// The ChRIS backend's elevation, its chili half mocked above.
(await import('../src/core/backend.js')).backend_install({
  id: 'chris',
  session: {} as never,
  elevate: (await import('@fnndsc/chili/commands/connect/elevation.js')).elevation_run,
});
const { surface_set, HeadlessSurface } = await import('../src/core/surface.js');

function surface_create(answers: string[], tty: boolean = true): Surface {
  return {
    capabilities: {
      hiddenInput: true,
      localEdit: false,
      tty,
      pipeSegments: false,
      shellCommands: false,
    },
    prompt: jest.fn(async (): Promise<string> => answers.shift() ?? ''),
    pipeSegment: async (_command: string, input: Buffer): Promise<Buffer> => input,
    shellCommand: async (): Promise<number> => 1,
    localEdit: async (): Promise<{ content: string; changed: boolean }> => ({ content: '', changed: false }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  process.exitCode = 0;
  surface_set(new HeadlessSurface());
  mockElevationRun.mockImplementation(async (
    _credentials: unknown,
    operation: () => Promise<CommandEnvelope>,
  ): Promise<CommandEnvelope> => await operation());
});

describe('sudo on a backend with no administrator', () => {
  it('is refused by name, before any credential is asked for', async () => {
    const { backend_install, backend_get } = await import('../src/core/backend.js');
    const chris = backend_get();
    backend_install({ id: 'plain', session: {} as never });
    const run = jest.fn<(command: string, args: string[]) => Promise<CommandEnvelope>>();
    const envelope: CommandEnvelope = await sudoCommand_run(['ls'], run);
    backend_install(chris);
    expect(envelope.renderedErr).toContain('sudo: this session has no administrator to become.');
    expect(run).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });
});

describe('sudoCommand_run', () => {
  it('prompts on the active surface and scopes one nested command', async (): Promise<void> => {
    const surface: Surface = surface_create(['admin', 'secret']);
    surface_set(surface);
    const run = jest.fn(async (): Promise<CommandEnvelope> => ({ status: 'ok', rendered: 'done\n' }));

    await expect(sudoCommand_run(['group', 'adduser', 'pacs_users', 'peter.hong'], run)).resolves.toEqual({
      status: 'ok', rendered: 'done\n',
    });

    expect(surface.prompt).toHaveBeenNthCalledWith(1, { message: 'Administrator username: ' });
    expect(surface.prompt).toHaveBeenNthCalledWith(2, { message: 'Administrator password: ', hidden: true });
    expect(mockElevationRun).toHaveBeenCalledWith(
      { username: 'admin', password: 'secret' },
      expect.any(Function),
    );
    expect(run).toHaveBeenCalledWith('group', ['adduser', 'pacs_users', 'peter.hong']);
  });

  it('fails clearly before prompting when the surface cannot read a secret', async (): Promise<void> => {
    const envelope: CommandEnvelope = await sudoCommand_run(['group', 'adduser', 'pacs_users', 'peter.hong'], jest.fn());

    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('cannot securely collect administrator credentials');
    expect(mockElevationRun).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('allows a non-TTY surface that explicitly supports hidden input', async (): Promise<void> => {
    const surface: Surface = surface_create(['admin', 'secret'], false);
    surface_set(surface);
    const run = jest.fn(async (): Promise<CommandEnvelope> => ({ status: 'ok', rendered: 'done\n' }));

    await expect(sudoCommand_run(['group', 'adduser', 'pacs_users', 'peter.hong'], run)).resolves.toEqual({
      status: 'ok', rendered: 'done\n',
    });
    expect(run).toHaveBeenCalled();
  });

  it('does not allow nested sudo', async (): Promise<void> => {
    const envelope: CommandEnvelope = await sudoCommand_run(['sudo', 'group', 'adduser', 'pacs_users', 'peter.hong'], jest.fn());

    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('nested elevation is not supported');
  });

  it('preserves pathname provenance when forwarding nested arguments', async (): Promise<void> => {
    const args: string[] & { pathnameExpanded?: readonly boolean[] } = ['download', '/remote/a', '/tmp/out'];
    Object.defineProperty(args, 'pathnameExpanded', { value: [false, true, false] });
    const surface: Surface = surface_create(['admin', 'secret']);
    surface_set(surface);
    const run = jest.fn(async (_command: string, commandArgs: string[]): Promise<CommandEnvelope> => {
      expect((commandArgs as typeof args).pathnameExpanded).toEqual([true, false]);
      return { status: 'ok', rendered: '' };
    });

    await sudoCommand_run(args, run);

    expect(run).toHaveBeenCalledWith('download', expect.any(Array));
  });
});

describe('a sudo that fails says what failed', () => {
  beforeEach(() => surface_set(surface_create(['admin', 'secret'])));

  it('an unreachable CUBE is said as that, never as authentication', async (): Promise<void> => {
    mockElevationRun.mockRejectedValueOnce(new Error('Could not reach https://cube/api/v1/ (ECONNREFUSED).'));
    const envelope: CommandEnvelope = await sudoCommand_run(['group', 'list'], jest.fn());
    expect(envelope.renderedErr).toContain('sudo: could not sign in as admin: Could not reach https://cube/api/v1/ (ECONNREFUSED).');
    expect(envelope.renderedErr).not.toContain('authentication');
    expect(process.exitCode).toBe(1);
  });

  it('a command that throws as the administrator is said as the command\'s failure', async (): Promise<void> => {
    const run = jest.fn(async (): Promise<CommandEnvelope> => { throw new Error('boom'); });
    const envelope: CommandEnvelope = await sudoCommand_run(['group', 'adduser', 'pacs_users', 'peter.hong'], run);
    expect(envelope.renderedErr).toContain('sudo group: boom');
    expect(envelope.renderedErr).not.toContain('authentication');
  });

  it('a question that cannot be asked is said as itself', async (): Promise<void> => {
    const surface: Surface = surface_create([]);
    surface.prompt = jest.fn(async (): Promise<string> => { throw new Error('the question was cancelled'); });
    surface_set(surface);
    const envelope: CommandEnvelope = await sudoCommand_run(['group', 'list'], jest.fn());
    expect(envelope.renderedErr).toContain('sudo: the question was cancelled');
    expect(mockElevationRun).not.toHaveBeenCalled();
  });
});

describe('elevation hints', () => {
  it('recognizes authorization failures but not ordinary validation errors', (): void => {
    expect(authorizationFailure_is('Request failed with status code 403')).toBe(true);
    expect(authorizationFailure_is('permission denied')).toBe(true);
    expect(authorizationFailure_is('You do not have permission to perform this action.')).toBe(true);
    expect(authorizationFailure_is('Username does not exist')).toBe(false);
  });

  it('builds a copyable sudo rerun', (): void => {
    expect(sudoHint_build('group adduser', ['pacs_users', 'peter.hong']))
      .toContain('sudo group adduser pacs_users peter.hong');
  });
});
