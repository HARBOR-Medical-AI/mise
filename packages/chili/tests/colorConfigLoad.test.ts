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
    expect(out).toHaveLength(10);
    expect(out[0]).toContain('bin');
    expect(out[1]).toContain('/usr');
    expect(out[2]).toContain('etc');
    expect(out[3]).toContain('pl-dircopy');
    expect(out[3]).toContain('-v2.1.0');
    expect(out[4]).toContain('pl-dircopy');
    expect(out[5]).toContain('pipe-1');
    expect(out[6]).toContain('feed_12');
    expect(out[7]).toContain('notes.txt');
    expect(out[8]).toContain('mystery');
    expect(out[9]).toContain('proto');
  });
});
