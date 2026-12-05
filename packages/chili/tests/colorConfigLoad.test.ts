/**
 * @file The color file is read once and its absence said once (#966), and the published package carries it.
 */
import { execFileSync } from 'child_process';
import * as path from 'path';
import { colorConfigLoader_make, COLOR_CONFIG_FALLBACK } from '../src/config/colorConfigLoad';

const packageRoot: string = path.resolve(__dirname, '..');

describe('colorConfigLoader_make', () => {
  it('reads the package\'s colors.yml once and keeps it, warning about nothing', () => {
    const warnings: string[] = [];
    const load = colorConfigLoader_make(path.join(packageRoot, 'config', 'colors.yml'), (message: string): void => { warnings.push(message); });
    const first = load();
    expect(first.fileTypes.dir).toBeDefined();
    expect(load()).toBe(first);
    expect(warnings).toEqual([]);
  });

  it('with the file missing, warns once per process, not once per call, and keeps the fallback', () => {
    const warnings: string[] = [];
    const load = colorConfigLoader_make(path.join(packageRoot, 'config', 'no-such-colors.yml'), (message: string): void => { warnings.push(message); });
    expect(load()).toBe(COLOR_CONFIG_FALLBACK);
    load();
    load();
    load();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Could not load color config: .*ENOENT/);
  });
});

describe('the published package', () => {
  it('carries config/colors.yml (npm pack lists it), where the loader looks for it', () => {
    const out: string = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: packageRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const packed = JSON.parse(out) as Array<{ files: Array<{ path: string }> }>;
    const files: string[] = (packed[0]?.files ?? []).map((file: { path: string }): string => file.path);
    expect(files).toContain('config/colors.yml');
  }, 60_000);

  it('fileSystemItem_colorize styles specialPaths, plugins, pipelines, jobs, fileTypes, and unknown/constructor types', () => {
    const modUrl: string = path.join(packageRoot, 'dist', 'config', 'colorConfig.js');
    const script: string = `
      import { fileSystemItem_colorize } from ${JSON.stringify(modUrl)};
      const out = [
        fileSystemItem_colorize('bin', 'dir', '/bin'),
        fileSystemItem_colorize('/usr', 'dir'),
        fileSystemItem_colorize('etc', 'dir'),
        fileSystemItem_colorize('pl-dircopy-v2.1.0', 'plugin'),
        fileSystemItem_colorize('pl-dircopy', 'plugin'),
        fileSystemItem_colorize('pipe-1', 'pipeline'),
        fileSystemItem_colorize('feed_12', 'job'),
        fileSystemItem_colorize('notes.txt', 'file'),
        fileSystemItem_colorize('mystery', 'unknown-kind'),
        fileSystemItem_colorize('proto', 'constructor'),
      ];
      console.log(JSON.stringify(out));
    `;
    const raw: string = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: packageRoot,
      env: { ...process.env, FORCE_COLOR: '1' },
      encoding: 'utf8',
    });
    const out = JSON.parse(raw.trim()) as string[];
    expect(out).toEqual([
      '\u001b[1m\u001b[35m\uf07c \u001b[39m\u001b[22m\u001b[1m\u001b[35mbin\u001b[39m\u001b[22m',
      '\u001b[1m\u001b[35m\uf07c \u001b[39m\u001b[22m\u001b[1m\u001b[35m/usr\u001b[39m\u001b[22m',
      '\u001b[1m\u001b[33m\uf07c \u001b[39m\u001b[22m\u001b[1m\u001b[33metc\u001b[39m\u001b[22m',
      '\u001b[32m\u001b[1m\uf013 \u001b[22m\u001b[39m\u001b[32m\u001b[1mpl-dircopy\u001b[22m\u001b[39m\u001b[32m\u001b[2m-v2.1.0\u001b[22m\u001b[39m',
      '\u001b[92m\u001b[1m\uf013 \u001b[22m\u001b[39m\u001b[92m\u001b[1mpl-dircopy\u001b[22m\u001b[39m',
      '\u001b[35m\u001b[1m\uf013 \u001b[22m\u001b[39m\u001b[35m\u001b[1mpipe-1\u001b[22m\u001b[39m',
      '\u001b[36m\u001b[1m\uf15b \u001b[22m\u001b[39m\u001b[36m\u001b[1mfeed_12\u001b[22m\u001b[39m',
      '\u001b[37m\uf15b \u001b[39m\u001b[37mnotes.txt\u001b[39m',
      '\u001b[37m\uf15b \u001b[39m\u001b[37mmystery\u001b[39m',
      '\u001b[37m\uf15b \u001b[39m\u001b[37mproto\u001b[39m',
    ]);
  });
});
