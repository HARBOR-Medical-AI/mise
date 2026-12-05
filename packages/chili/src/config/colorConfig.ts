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
 * Resolves the icon prefix for `type` when icons are enabled in `config`.
 *
 * @param config - Loaded color configuration.
 * @param type - Item type key.
 * @returns The icon prefix with trailing space, or empty string.
 */
function itemIcon_resolve(config: ColorConfig, type: string): string {
  if (!config.icons || !config.icons.enabled) return '';
  const iconKey: string = Object.prototype.hasOwnProperty.call(config.icons, type) ? type : 'file';
  const iconValue: unknown = Reflect.get(config.icons, iconKey);
  return (typeof iconValue === 'string' ? iconValue : '') + ' ';
}

/**
 * Reads an own truthy `ColorStyle` entry from `specialPaths`.
 *
 * @param specialPaths - Special path styles map.
 * @param key - Candidate path key.
 * @returns The truthy `ColorStyle`, or null.
 */
function specialPath_lookup(specialPaths: Record<string, ColorStyle>, key: string): ColorStyle | null {
  if (!Object.prototype.hasOwnProperty.call(specialPaths, key)) return null;
  const present: boolean = Boolean(Reflect.get(specialPaths, key));
  return present ? specialPaths[key] : null;
}

/**
 * Looks up a matching `ColorStyle` in `specialPaths` by `fullPath`, `name`, or `/${name}`.
 *
 * @param specialPaths - Special path styles map.
 * @param name - Item name.
 * @param fullPath - Full path, if provided.
 * @returns The matching `ColorStyle`, or null.
 */
function specialPathStyle_find(specialPaths: Record<string, ColorStyle>, name: string, fullPath: string | undefined): ColorStyle | null {
  if (fullPath) {
    const byFull: ColorStyle | null = specialPath_lookup(specialPaths, fullPath);
    if (byFull !== null) return byFull;
  }
  return specialPath_lookup(specialPaths, name) ?? specialPath_lookup(specialPaths, `/${name}`);
}

/**
 * Formats `name` and optional `icon` with a `ColorStyle`.
 *
 * @param name - Item name.
 * @param icon - Icon prefix.
 * @param style - Color style to apply.
 * @returns The styled text.
 */
function styleWithIcon_format(name: string, icon: string, style: ColorStyle): string {
  const styled: string = colorStyle_apply(name, style);
  return icon ? colorStyle_apply(icon, style) + styled : styled;
}

/**
 * Formats a versioned or builtin plugin item (`type === 'plugin'`).
 *
 * @param name - Plugin name.
 * @param icon - Icon prefix.
 * @returns The colorized plugin string.
 */
function pluginItem_colorize(name: string, icon: string): string {
  if (name.includes('-v')) {
    const lastVIndex: number = name.lastIndexOf('-v');
    const pluginName: string = name.substring(0, lastVIndex);
    const version: string = name.substring(lastVIndex);
    const iconStyled: string = icon ? chalk.green.bold(icon) : '';
    return iconStyled + chalk.green.bold(pluginName) + chalk.green.dim(version);
  }
  const iconStyled: string = icon ? chalk.greenBright.bold(icon) : '';
  return iconStyled + chalk.greenBright.bold(name);
}

/**
 * Resolves the `ColorStyle` for `type` from `fileTypes`, falling back to `fileTypes.file` when missing or nullish.
 *
 * @param fileTypes - File-type styles map.
 * @param type - Item type key.
 * @returns The resolved `ColorStyle`.
 */
function fileTypeStyle_resolve(fileTypes: ColorConfig['fileTypes'], type: string): ColorStyle {
  const raw: unknown = Object.prototype.hasOwnProperty.call(fileTypes, type) ? Reflect.get(fileTypes, type) : undefined;
  return raw !== null && raw !== undefined ? fileTypes[type as keyof typeof fileTypes] : fileTypes.file;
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
  const icon: string = itemIcon_resolve(config, type);
  const specialStyle: ColorStyle | null = specialPathStyle_find(config.specialPaths, name, fullPath);
  if (specialStyle !== null) return styleWithIcon_format(name, icon, specialStyle);
  if (type === 'plugin') return pluginItem_colorize(name, icon);
  if (type === 'pipeline') return (icon ? chalk.magenta.bold(icon) : '') + chalk.magenta.bold(name);
  if (type === 'job') return (icon ? chalk.cyan.bold(icon) : '') + chalk.cyan.bold(name);
  return styleWithIcon_format(name, icon, fileTypeStyle_resolve(config.fileTypes, type));
}
