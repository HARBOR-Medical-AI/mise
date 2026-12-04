import { jest, describe, it, expect, beforeEach, afterEach, beforeAll } from '@jest/globals';
import type { CommandEnvelope } from '@fnndsc/menu';
import { commands_register } from '../src/core/commandRegistry.js';
import { SHELL_WORDS } from '../src/core/shellWords.js';
import { backend_install } from '../src/core/backend.js';
import { chrisHelp_install, declarations_install, everyVerb_install } from './support/chrisHelp.js';
import {
  text_boxFormat,
  commandHelp_get,
  help_render,
  pluginExecutableHelp_render,
  pipelineExecutableHelp_render,
  args_checkHasHelpFlag,
  helpCommand,
  builtinCommands_list,
} from '../src/builtins/help.js';
import { words_run } from './support/words.js';

const help_words = words_run(helpCommand);

// The core's declared commands (ls) carry their help in their declarations.
declarations_install();

let logSpy: jest.SpiedFunction<typeof console.log>;
beforeEach(() => {
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  logSpy.mockRestore();
});

describe('text_boxFormat', () => {
  it('indents a short string on a single line', () => {
    expect(text_boxFormat('hello', 78, 2)).toBe('  hello');
  });

  it('honours a custom indent', () => {
    expect(text_boxFormat('x', 78, 4)).toBe('    x');
  });

  it('wraps words that exceed the content width', () => {
    expect(text_boxFormat('aaa bbb ccc', 10, 0)).toBe('aaa bbb\nccc');
  });

  it('collapses runs of whitespace', () => {
    expect(text_boxFormat('a    b', 78, 0)).toBe('a b');
  });
});

describe('commandHelp_get', () => {
  it('renders the sections for a known command', () => {
    const help = commandHelp_get('ls');
    expect(help).toBeDefined();
    expect(help).toContain('LS');
    expect(help).toContain('USAGE');
    expect(help).toContain('DESCRIPTION');
  });

  it('returns undefined for an unknown command', () => {
    expect(commandHelp_get('nonexistentcmd')).toBeUndefined();
  });
});

describe('help_render', () => {
  it('returns the rendered help for a known command', () => {
    expect(help_render('ls')).toContain('USAGE');
  });

  it('notes when no help exists', () => {
    expect(help_render('nonexistentcmd')).toContain('No help available');
  });

  it('renders dynamic pipeline executable operations', () => {
    const help: string = pipelineExecutableHelp_render('example_pipeline_id42');
    expect(help).toContain('example_pipeline_id42');
    expect(help).toContain('--diagram --withargs');
    expect(help).toContain('--signalflow');
    expect(help).toContain('--manifest');
    expect(help).toContain('--source, --readme');
  });

  it('renders dynamic plugin executable operations', () => {
    const help: string = pluginExecutableHelp_render('pl-dircopy-v2.1.3');
    expect(help).toContain('pl-dircopy-v2.1.3');
    expect(help).toContain('--parameters');
    expect(help).toContain('--readme --raw');
  });
});

describe('args_checkHasHelpFlag', () => {
  it('detects --help', () => {
    expect(args_checkHasHelpFlag(['--help'])).toBe(true);
  });

  it('detects -h by default', () => {
    expect(args_checkHasHelpFlag(['-h'])).toBe(true);
  });

  it('treats -h as human-readable for ls and du', () => {
    expect(args_checkHasHelpFlag(['-h'], 'ls')).toBe(false);
    expect(args_checkHasHelpFlag(['-h'], 'du')).toBe(false);
  });

  it('does not treat --help as help for a plugin-executable name', () => {
    expect(args_checkHasHelpFlag(['--help'], 'pl-dircopy-v1.0')).toBe(false);
  });

  it('returns false with no flags', () => {
    expect(args_checkHasHelpFlag([])).toBe(false);
  });
});

describe('help in a session with nothing of its own', () => {
  it('lists only what the shell answers, and has no page for a verb it cannot run', async () => {
    // Nothing of its own to run: no section of commands, only the Shell.
    const envelope = await help_words([]);
    expect(envelope.rendered).toContain('chell — the ChRIS shell');
    expect(envelope.rendered).not.toContain('sudo');
    expect(envelope.rendered).not.toContain('Imaging');
    // fortune has a help entry and no handler here (cat, cd and ls, declared, bring both).
    expect((await help_words(['fortune'])).rendered).toContain("No help available for 'fortune'");
  });
});

describe('help in a session that has the verbs', () => {
  beforeAll(() => {
    // The shell's own words, as the core registers them; ls, declared, comes with the stand-ins.
    commands_register({ shellWords: SHELL_WORDS });
    chrisHelp_install();
    backend_install({
      id: 'test',
      session: {
        init: async () => undefined, identity_get: async () => ({ user: 'u', where: 'w', connected: true }),
        user_get: async () => 'u', home_get: async () => '/home/u', cwd_load: async () => null, cwd_save: async () => undefined,
      },
      elevate: async (_credentials, run) => run(),
      fallback: { help: async (name: string) => (/-v[^/]+$/.test(name) ? pluginExecutableHelp_render(name) : null) },
    });
  });

  it('lists sections with their commands, sudo among them when the backend can elevate', async () => {
    expect((await help_words([])).rendered).toContain('Navigation');
    expect((await help_words(['Admin'])).rendered).toContain('sudo');
  });

  it('shows a specific command help when named', async () => {
    const envelope = await help_words(['ls']);
    expect(envelope.rendered).toContain('USAGE');
  });

  it('lists the imaging commands in their own section', async () => {
    expect((await help_words([])).rendered).toContain('Imaging');
    const envelope = await help_words(['Imaging']);
    // A summary, not the whole description, on the listing line.
    expect(envelope.rendered).toContain('Show a DICOM series or a volume');
  });

  it('asks the backend for a name that is not a verb (ChRIS: a plugin version)', async () => {
    const envelope = await help_words(['pl-dircopy-v2.1.3']);
    expect(envelope.rendered).toContain('pl-dircopy-v2.1.3');
    expect(envelope.rendered).toContain('--parameters');
    expect((await help_words(['nosuch'])).rendered).toContain("No help available for 'nosuch'");
  });

  it('renders variables, games, notes, POSIX, Games section, and shell topics', async () => {
    expect((await help_words(['variables'])).rendered).toContain('VARIABLES');
    const prev = (await import('../src/core/backend.js')).backend_get();
    backend_install({
      ...prev,
      fallback: { help: async (name: string) => (name === 'variables' ? 'BACKEND VARIABLES PAGE\n' : null) },
    });
    expect((await help_words(['variables'])).rendered).toBe('BACKEND VARIABLES PAGE\n');
    backend_install({ ...prev, fallback: undefined });
    expect((await help_words(['variables'])).rendered).toContain('VARIABLES');
    backend_install(prev);
    expect((await help_words(['games'])).rendered).toContain('/usr/games');
    expect((await help_words(['Games'])).rendered).toContain('/usr/games');
    expect((await help_words(['POSIX'])).rendered).toContain('POSIX');
    expect((await help_words(['pipes'])).rendered).toContain('PIPES');
    expect((await help_words(['notes'])).status).toBe('ok');
  });
});

describe('help metadata accessors', () => {
  beforeAll(() => {
    chrisHelp_install();
    everyVerb_install();
  });

  it('lists the known builtin commands', () => {
    const commands = builtinCommands_list();
    expect(commands.length).toBeGreaterThan(0);
    expect(commands).toContain('ls');
    expect(commands).toContain('cd');
    // `image` is a listable command, so tab-completion offers it.
    expect(commands).toContain('image');
  });
});

describe('apropos and man', () => {
  it('apropos finds by a word, says nothing appropriate (exit 1), and man is help by its Unix name', async () => {
    const { aproposCommand, manCommand } = await import('../src/builtins/sys/apropos.js');
    const apropos_words = words_run(aproposCommand);
    const man_words = words_run(manCommand);
    expect((await apropos_words(['dicom'])).rendered).toContain('image');
    expect((await apropos_words([])).status).toBe('error');
    process.exitCode = 0;
    expect((await apropos_words(['zzzq-nothing'])).rendered).toContain('nothing appropriate');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    expect((await man_words(['-k', 'dicom'])).rendered).toContain('image');
    expect((await man_words(['ls'])).rendered).toContain('USAGE');
    expect((await man_words([])).status).toBe('error');
  });
});
