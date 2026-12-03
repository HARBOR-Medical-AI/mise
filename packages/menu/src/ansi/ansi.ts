/**
 * @file ANSI SGR to HTML conversion, for any surface that shows the
 * session's text in a browser.
 *
 * The engine's rendered stream is ANSI-colored text (chalk emits 16-color,
 * 256-color, and truecolor SGR sequences). The ARGUS console renders that
 * stream as HTML, in the prototype's styled-transcript tradition, and the
 * porter's greeter renders a daemon's boot rows the same way, so this
 * module converts SGR runs into `<span style>` runs. Non-SGR escape
 * sequences (cursor movement, erasures) are dropped: the transcript is a
 * document, not a screen buffer, so positioning has no meaning here. All
 * text content is entity-escaped before markup is added.
 *
 * It lives in the wire package, beside the brain, because a browser has to
 * load it and it touches nothing but strings. It is also the `@fnndsc/menu/ansi`
 * subpath's front: the escape grammar (`grammar.ts`), its plain-text faces
 * (`plain.ts`), the chunkings streaming readers are tested with, and the
 * terminal state mark are re-exported from here. Every sequence is read by
 * the one grammar: this module holds no pattern of its own.
 *
 * Key components:
 * - ansi_renderHtml: a whole text as HTML span runs.
 * - ansiTokens_renderHtml, AnsiStyle: tokens rendered from a style a caller carries across lines.
 * - html_escape: text made safe for markup.
 * - CONSOLE_PALETTE, ANSI_PALETTE: the colours.
 *
 * Typical usage:
 * ```ts
 * block.innerHTML = ansi_renderHtml(envelope.rendered);
 * ```
 *
 * Dependencies: `grammar.ts` and `plain.ts`.
 *
 * @module
 */

import type { AnsiToken } from './grammar.js';
import { ansi_tokenize } from './plain.js';

/** The 16 base ANSI colors, warmed slightly toward the LCARS palette. */
const BASE_COLORS: string[] = [
  '#000000', '#f24444', '#33cc66', '#ffaa44',
  '#5599ff', '#cc88ff', '#44cccc', '#ffeecc',
  '#777777', '#ff6666', '#66ee99', '#ffcc66',
  '#77bbff', '#dd99ff', '#66dddd', '#ffffff',
];

/**
 * The sixteen ANSI colours the console draws (black, red, green, yellow,
 * blue, magenta, cyan, white, then their bright forms): one table for the
 * transcript and the terminal alike.
 */
export const ANSI_PALETTE: ReadonlyArray<string> = BASE_COLORS;

/** The named colours the console's listing speaks in, as chalk names them. */
export type ConsoleColour = 'yellow' | 'white' | 'cyan' | 'green' | 'magenta';

/**
 * The console's palette by chalk name: what `ls` paints a directory, a
 * file, a link, a plugin and a pipeline with, read from the same table the
 * console renders SGR codes through.
 */
export const CONSOLE_PALETTE: Readonly<Record<ConsoleColour, string>> = {
  yellow: BASE_COLORS[3] as string,
  white: BASE_COLORS[7] as string,
  cyan: BASE_COLORS[6] as string,
  green: BASE_COLORS[2] as string,
  magenta: BASE_COLORS[5] as string,
};

/** The active display attributes of one SGR run. */
interface SgrState {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  inverse: boolean;
  underline: boolean;
}

/** A fresh, attribute-free state. */
function state_initial(): SgrState {
  return { fg: null, bg: null, bold: false, dim: false, italic: false, inverse: false, underline: false };
}

/**
 * Resolves one xterm 256-palette index to its hex color.
 *
 * @param index - The palette index (0-255).
 * @returns The `#rrggbb` color.
 */
function color256_resolve(index: number): string {
  if (index < 16) {
    return BASE_COLORS[index] ?? '#ffeecc';
  }
  if (index < 232) {
    const cube: number = index - 16;
    const steps: number[] = [0, 95, 135, 175, 215, 255];
    const r: number = steps[Math.floor(cube / 36) % 6] ?? 0;
    const g: number = steps[Math.floor(cube / 6) % 6] ?? 0;
    const b: number = steps[cube % 6] ?? 0;
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
  }
  const gray: number = 8 + (index - 232) * 10;
  return `#${((gray << 16) | (gray << 8) | gray).toString(16).padStart(6, '0')}`;
}

/**
 * Applies one SGR parameter sequence to a display state.
 *
 * @param state - The state to mutate.
 * @param params - The numeric SGR parameters.
 */
function sgr_apply(state: SgrState, params: number[]): void {
  for (let index: number = 0; index < params.length; index++) {
    const code: number = params[index] ?? 0;
    if (code === 0) {
      Object.assign(state, state_initial());
    } else if (code === 1) {
      state.bold = true;
    } else if (code === 2) {
      state.dim = true;
    } else if (code === 3) {
      state.italic = true;
    } else if (code === 4) {
      state.underline = true;
    } else if (code === 7) {
      state.inverse = true;
    } else if (code === 27) {
      state.inverse = false;
    } else if (code === 22) {
      state.bold = false;
      state.dim = false;
    } else if (code === 23) {
      state.italic = false;
    } else if (code === 24) {
      state.underline = false;
    } else if (code >= 30 && code <= 37) {
      state.fg = BASE_COLORS[code - 30] ?? null;
    } else if (code >= 90 && code <= 97) {
      state.fg = BASE_COLORS[code - 90 + 8] ?? null;
    } else if (code === 39) {
      state.fg = null;
    } else if (code >= 40 && code <= 47) {
      state.bg = BASE_COLORS[code - 40] ?? null;
    } else if (code >= 100 && code <= 107) {
      state.bg = BASE_COLORS[code - 100 + 8] ?? null;
    } else if (code === 49) {
      state.bg = null;
    } else if (code === 38 || code === 48) {
      const mode: number = params[index + 1] ?? 0;
      let color: string | null = null;
      if (mode === 5) {
        color = color256_resolve(params[index + 2] ?? 0);
        index += 2;
      } else if (mode === 2) {
        const r: number = params[index + 2] ?? 0;
        const g: number = params[index + 3] ?? 0;
        const b: number = params[index + 4] ?? 0;
        color = `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
        index += 4;
      }
      if (code === 38) {
        state.fg = color;
      } else {
        state.bg = color;
      }
    }
  }
}

/**
 * Renders one state as a CSS style attribute value.
 *
 * @param state - The display state.
 * @returns The style string; empty when the state carries no attributes.
 */
function state_renderStyle(state: SgrState): string {
  const rules: string[] = [];
  // Inverse swaps the roles; the screen's defaults stand in for unset sides
  // (daybreak text on the black glass).
  const fg: string | null = state.inverse ? (state.bg ?? '#000') : state.fg;
  const bg: string | null = state.inverse ? (state.fg ?? 'var(--daybreak)') : state.bg;
  if (fg !== null) {
    rules.push(`color:${fg}`);
  }
  if (bg !== null) {
    rules.push(`background-color:${bg}`);
  }
  if (state.bold) {
    rules.push('font-weight:bold');
  }
  if (state.dim) {
    rules.push('opacity:0.55');
  }
  if (state.italic) {
    rules.push('font-style:italic');
  }
  if (state.underline) {
    rules.push('text-decoration:underline');
  }
  return rules.join(';');
}

/**
 * Escapes text for safe HTML interpolation, as content or inside a quoted
 * attribute: both quotes are escaped, so a value cannot end the attribute
 * it was written into.
 *
 * @param text - The raw text.
 * @returns The entity-escaped text.
 */
export function html_escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A display style SGR sequences build up: what a run of words is drawn in.
 * Carried from one rendering to the next by a caller that draws a stream a
 * line at a time, so a colour set on one line goes on into the next, as it
 * does on a terminal.
 *
 * @example
 * ```ts
 * const style: AnsiStyle = ansiStyle_make();
 * ```
 */
export type AnsiStyle = SgrState;

/**
 * A style with no attributes.
 *
 * @returns The style.
 *
 * @example
 * ```ts
 * const style: AnsiStyle = ansiStyle_make();
 * ```
 */
export function ansiStyle_make(): AnsiStyle {
  return state_initial();
}

/**
 * A copy of a style, for rendering from it without changing it.
 *
 * @param style - The style.
 * @returns The copy.
 *
 * @example
 * ```ts
 * const from: AnsiStyle = ansiStyle_copy(lineStart);
 * ```
 */
export function ansiStyle_copy(style: AnsiStyle): AnsiStyle {
  return { ...style };
}

/**
 * Renders tokens as HTML span runs, from a style the SGR tokens change as
 * they pass: words become styled, escaped spans; every other control is
 * dropped (the transcript is a document, not a screen buffer); carriage
 * returns are dropped too, a rewind being the caller's to honour.
 *
 * @param tokens - The tokens, in order.
 * @param style - The style the first word is drawn in; left as the last token leaves it.
 * @returns HTML markup safe to insert into a transcript.
 *
 * @example
 * ```ts
 * ansiTokens_renderHtml(ansi_tokenize('\x1b[32mok'), ansiStyle_make()); // '<span style="color:#33cc66">ok</span>'
 * ```
 */
export function ansiTokens_renderHtml(tokens: ReadonlyArray<AnsiToken>, style: AnsiStyle): string {
  let html: string = '';
  for (const token of tokens) {
    if (token.kind === 'sgr') {
      sgr_apply(style, token.params);
    } else if (token.kind === 'text') {
      const escaped: string = html_escape(token.text.replace(/\r/g, ''));
      if (escaped === '') continue;
      const css: string = state_renderStyle(style);
      html += css.length > 0 ? `<span style="${css}">${escaped}</span>` : escaped;
    }
  }
  return html;
}

/**
 * Converts ANSI-decorated text to HTML span runs.
 *
 * SGR sequences (`...m`) become styled spans; every other escape sequence
 * is dropped. Newlines are preserved for `white-space: pre-wrap` layout.
 *
 * This function renders one text from a plain style and holds no cursor
 * state, so carriage returns mean nothing at this layer and are stripped.
 * Honouring a `\r` rewind belongs to the caller that owns the transcript
 * (see `ArgusTerminal.output_write`), which alone knows what the current
 * line is.
 *
 * @param text - The ANSI-decorated text.
 * @returns HTML markup safe to insert into the transcript.
 *
 * @example
 * ```ts
 * ansi_renderHtml('\x1b[32m[ OK ]\x1b[39m Connect'); // '<span style="color:#33cc66">[ OK ]</span> Connect'
 * ```
 */
export function ansi_renderHtml(text: string): string {
  return ansiTokens_renderHtml(ansi_tokenize(text), state_initial());
}

export * from './grammar.js';
export * from './plain.js';
export * from './chunkings.js';
export * from './terminalState.js';
