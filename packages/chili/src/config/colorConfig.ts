/**
 * @file Color Configuration Loader
 *
 * Loads and manages color scheme configuration for file system types
 * from the colors.yml configuration file.
 *
 * @module
 */
import * as path from 'path';
import { fileURLToPath } from 'url';
import chalk from 'chalk';
import { chiliErrLog } from "../screen/output.js";
import { chalkColor_get, type ChalkColorFunction } from "../screen/screen.js";
import { colorConfigLoader_make, type ColorConfig, type ColorStyle } from './colorConfigLoad.js';

export type { ColorStyle, IconConfig, ColorConfig } from './colorConfigLoad.js';

/**
 * Loads the color configuration from colors.yml, once per process: the
 * file's, or the fallback after a single warning.
 */
const colorConfig_load: () => ColorConfig = colorConfigLoader_make(
  // Use import.meta.url for ESM (chili is built as ESM): the package root's config/.
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../config/colors.yml'),
  (message: string): void => chiliErrLog(message),
);

/**
 * Applies color style to text using chalk.
 *
 * @param text - The text to colorize.
 * @param style - The color style configuration.
 * @returns The colorized text.
 */
function colorStyle_apply(text: string, style: ColorStyle): string {
  let styledText: string = text;

  // Apply color
  if (style.color) {
    const colorFn: ChalkColorFunction | undefined = chalkColor_get(style.color);
    if (colorFn) styledText = colorFn(styledText);
  }

  // Apply modifiers
  if (style.bold) styledText = chalk.bold(styledText);
  if (style.dim) styledText = chalk.dim(styledText);
  if (style.italic) styledText = chalk.italic(styledText);
  if (style.underline) styledText = chalk.underline(styledText);
  if (style.inverse) styledText = chalk.inverse(styledText);
  if (style.strikethrough) styledText = chalk.strikethrough(styledText);

  return styledText;
}

/**
 * Gets the colorized text for a file system item based on its type.
 *
 * @param name - The name of the item.
 * @param type - The item's type: a known kind ('dir', 'file', 'link', 'plugin', 'pipeline', 'vfs', 'job'), or any other, drawn as a plain file.
 * @param fullPath - Optional full path for special path handling.
 * @returns The colorized name with optional icon prefix.
 */
export function fileSystemItem_colorize(
  name: string,
  type: string,
  fullPath?: string
): string {
  const config: ColorConfig = colorConfig_load();

  let icon: string = '';
  if (config.icons && config.icons.enabled) {
    const iconKey: string = type in config.icons ? type : 'file';
    const iconValue: unknown = Reflect.get(config.icons, iconKey);
    icon = (typeof iconValue === 'string' ? iconValue : '') + ' ';
  }

  if (fullPath && config.specialPaths[fullPath]) {
    const styled: string = colorStyle_apply(name, config.specialPaths[fullPath]);
    return icon ? colorStyle_apply(icon, config.specialPaths[fullPath]) + styled : styled;
  }

  // Fallback: check if the name itself is a special path key
  if (config.specialPaths[name]) {
    const styled: string = colorStyle_apply(name, config.specialPaths[name]);
    return icon ? colorStyle_apply(icon, config.specialPaths[name]) + styled : styled;
  }

  // Fallback: check if /name is a special path key
  if (config.specialPaths[`/${name}`]) {
    const styled: string = colorStyle_apply(name, config.specialPaths[`/${name}`]);
    return icon ? colorStyle_apply(icon, config.specialPaths[`/${name}`]) + styled : styled;
  }

  // Special handling for plugins with versions: color version part differently
  if (type === 'plugin' && name.includes('-v')) {
    const lastVIndex: number = name.lastIndexOf('-v');
    const pluginName: string = name.substring(0, lastVIndex);
    const version: string = name.substring(lastVIndex);

    // Plugin name in bold green, version in dim green
    const nameStyled: string = chalk.green.bold(pluginName);
    const versionStyled: string = chalk.green.dim(version);
    const iconStyled: string = icon ? chalk.green.bold(icon) : '';

    return iconStyled + nameStyled + versionStyled;
  }

  // Special handling for plugins without versions (builtins in /usr/bin): bright green
  if (type === 'plugin' && !name.includes('-v')) {
    const styled: string = chalk.greenBright.bold(name);
    const iconStyled: string = icon ? chalk.greenBright.bold(icon) : '';
    return iconStyled + styled;
  }

  // Pipeline: bold magenta
  if (type === 'pipeline') {
    const styled: string = chalk.magenta.bold(name);
    const iconStyled: string = icon ? chalk.magenta.bold(icon) : '';
    return iconStyled + styled;
  }

  // Job (proc instance / feed dir): cyan bold like a directory — it IS navigable
  if (type === 'job') {
    const styled: string = chalk.cyan.bold(name);
    const iconStyled: string = icon ? chalk.cyan.bold(icon) : '';
    return iconStyled + styled;
  }

  // Apply file type styling
  const style: ColorStyle = config.fileTypes[type as keyof typeof config.fileTypes] ?? config.fileTypes.file;
  const styled: string = colorStyle_apply(name, style);
  const iconStyled: string = icon ? colorStyle_apply(icon, style) : '';
  return iconStyled + styled;
}
