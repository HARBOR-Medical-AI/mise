/**
 * @file The ANSI-to-HTML converter, moved here from the ARGUS console so the
 * porter's greeter renders a boot the way the console renders a transcript.
 */
import { describe, it, expect } from '@jest/globals';
import { ansi_renderHtml, html_escape, CONSOLE_PALETTE } from '../src/ansi/ansi';

describe('ansi_renderHtml', () => {
  it('leaves plain text alone, escaped', () => {
    expect(ansi_renderHtml('a < b & c')).toBe('a &lt; b &amp; c');
  });

  it('renders a 16-colour run as a styled span and resets after it', () => {
    expect(ansi_renderHtml('\x1b[32m[ OK ]\x1b[39m Connect')).toBe('<span style="color:#33cc66">[ OK ]</span> Connect');
  });

  it('renders bold, dim, inverse and underline', () => {
    expect(ansi_renderHtml('\x1b[1mbold\x1b[22m')).toContain('font-weight:bold');
    expect(ansi_renderHtml('\x1b[2mdim\x1b[22m')).toContain('opacity');
    expect(ansi_renderHtml('\x1b[4munder\x1b[24m')).toContain('underline');
    expect(ansi_renderHtml('\x1b[31m\x1b[7minv\x1b[27m\x1b[39m')).toContain('background');
  });

  it('renders 256-colour and truecolour foregrounds', () => {
    expect(ansi_renderHtml('\x1b[38;5;196mred\x1b[0m')).toMatch(/color:#[0-9a-f]{6}/);
    expect(ansi_renderHtml('\x1b[38;2;10;20;30mrgb\x1b[0m')).toContain('color:#0a141e');
    expect(ansi_renderHtml('\x1b[48;2;1;2;3mbg\x1b[0m')).toContain('background');
  });

  it('reads colon subparameters as their own structure: the intended colour, foreground and background', () => {
    expect(ansi_renderHtml('\x1b[38:2::255:0:0mX')).toBe('<span style="color:#ff0000">X</span>');
    expect(ansi_renderHtml('\x1b[48:2::0:0:255mX')).toBe('<span style="background-color:#0000ff">X</span>');
    expect(ansi_renderHtml('\x1b[38:2:10:20:30mX')).toBe('<span style="color:#0a141e">X</span>');
    expect(ansi_renderHtml('\x1b[38:5:196;1mX')).toBe('<span style="color:#ff0000;font-weight:bold">X</span>');
    expect(ansi_renderHtml('\x1b[38;2;255;0;0;48;2;0;0;255mX')).toBe('<span style="color:#ff0000;background-color:#0000ff">X</span>');
    // A colour's words are its own: what follows the colon form is the next attribute, not the colour's tail.
    expect(ansi_renderHtml('\x1b[38:2::255:0:0;4mX')).toBe('<span style="color:#ff0000;text-decoration:underline">X</span>');
  });

  it('reads 4:n as an underline\'s style and 4:0 as none, leaving the other attributes as they stand', () => {
    expect(ansi_renderHtml('\x1b[1;4mA\x1b[4:0mB')).toBe('<span style="font-weight:bold;text-decoration:underline">A</span><span style="font-weight:bold">B</span>');
    expect(ansi_renderHtml('\x1b[4:1mA')).toBe('<span style="text-decoration:underline">A</span>');
    expect(ansi_renderHtml('\x1b[31;4:2mA')).toBe('<span style="color:#f24444;text-decoration:underline double">A</span>');
    expect(ansi_renderHtml('\x1b[4:3mA\x1b[4:4mB\x1b[4:5mC')).toBe('<span style="text-decoration:underline wavy">A</span><span style="text-decoration:underline dotted">B</span><span style="text-decoration:underline dashed">C</span>');
    expect(ansi_renderHtml('\x1b[4:3m\x1b[24mA')).toBe('A');
  });

  it('drops cursor movement and a spinner\'s hide/show, and strips carriage returns', () => {
    expect(ansi_renderHtml('\x1b[?25la\x1b[2Kb\x1b[?25h\r')).toBe('ab');
    expect(ansi_renderHtml('\x1b]0;title\x07text')).toBe('text');
  });

  it('keeps newlines', () => {
    expect(ansi_renderHtml('one\ntwo')).toBe('one\ntwo');
  });
});

describe('html_escape', () => {
  it('escapes the three characters markup would read', () => {
    expect(html_escape('<a & b>')).toBe('&lt;a &amp; b&gt;');
  });

  it('escapes both quotes, so a value cannot end the attribute it is written into', () => {
    expect(html_escape(`a"b'c`)).toBe('a&quot;b&#39;c');
    expect(html_escape('" onmouseover="x')).toBe('&quot; onmouseover=&quot;x');
    // An ampersand is escaped once, before the quotes' own entities exist.
    expect(html_escape('&"')).toBe('&amp;&quot;');
  });
});

describe('CONSOLE_PALETTE', () => {
  it('names the five colours the console lists in', () => {
    expect(Object.keys(CONSOLE_PALETTE).sort()).toEqual(['cyan', 'green', 'magenta', 'white', 'yellow']);
    for (const hex of Object.values(CONSOLE_PALETTE)) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  });
});
