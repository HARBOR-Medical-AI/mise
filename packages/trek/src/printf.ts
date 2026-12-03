/**
 * @file C's printf formatting, as trek uses it.
 *
 * trek prints through printf with widths, precisions and flags
 * (`%5.1f`, `%14.14s`, `%-3d`); a faithful port prints exactly what the C
 * printed, so this formats as C does: conversions d i u c s f e g x o and
 * %%, flags - + space 0 #, width and precision (either may be `*`).
 * Written for the port (no BSD source here).
 *
 * @module
 */

/** One value printf may be handed. */
export type PrintfArg = number | string;

/** The values printf is handed, taken in order as the format asks for them. */
class PrintfArgs {
  /** The values. */
  private readonly args: PrintfArg[];
  /** The index of the next value to take. */
  private next: number = 0;

  /**
   * Holds the values for one format.
   *
   * @param args - The values, in order.
   */
  constructor(args: PrintfArg[]) {
    this.args = args;
  }

  /**
   * Takes the next value from the argument list (0 once it runs out).
   *
   * @returns The next value.
   */
  arg_take(): PrintfArg {
    return this.args[this.next++] ?? 0;
  }
}

/** One conversion's flags, width and precision, as its spec gives them. */
interface PrintfSpec {
  /** The flags, any of `-+ 0#`. */
  flags: string;
  /** The field width, never negative. */
  width: number;
  /** Whether the field is padded on the right. */
  left: boolean;
  /** The precision; null when none is given. */
  precision: number | null;
  /** The conversion letter. */
  conversion: string;
}

/** A conversion's text before it is padded to its field. */
interface PrintfField {
  /** The sign: `-`, `+`, a space, or nothing. */
  sign: string;
  /** The digits or characters. */
  body: string;
  /** Whether the `0` flag may pad it. */
  numeric: boolean;
}

/**
 * Formats values into text as C's sprintf does.
 *
 * Port: stands in for C's sprintf().
 *
 * @param format - The format string.
 * @param args - The values, in order.
 * @returns The text.
 */
export function sprintf(format: string, ...args: PrintfArg[]): string {
  let out: string = '';
  const values: PrintfArgs = new PrintfArgs(args);
  const spec: RegExp = /%([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d*))?(?:hh|h|ll|l|L|z|j|t)?([diucsfFeEgGxXo%])/g;
  let last: number = 0;
  let match: RegExpExecArray | null;
  while ((match = spec.exec(format)) !== null) {
    out += format.slice(last, match.index);
    last = spec.lastIndex;
    if (match[4] === '%') { out += '%'; continue; }
    const read: PrintfSpec = spec_read(match, values);
    const value: PrintfArg = values.arg_take();
    out += field_pad(read, conversion_format(read, value));
  }
  return out + format.slice(last);
}

/**
 * Reads one conversion's spec, taking a `*` width and then a `*` precision from the values, in that order.
 *
 * @param match - The spec as the pattern matched it.
 * @param values - The values; a `*` takes the next.
 * @returns The flags, width (a negative one turned left), precision and conversion.
 */
function spec_read(match: RegExpExecArray, values: PrintfArgs): PrintfSpec {
  const [, flags = '', widthSpec, precSpec, conversion = '']: RegExpExecArray = match;
  let width: number = widthSpec === undefined ? 0 : widthSpec === '*' ? Number(values.arg_take()) : Number(widthSpec);
  let left: boolean = flags.includes('-');
  if (width < 0) { left = true; width = -width; }
  const precision: number | null = precSpec === undefined ? null : precSpec === '*' ? Number(values.arg_take()) : Number(precSpec || '0');
  return { flags, width, left, precision, conversion };
}

/**
 * The sign a signed conversion prints.
 *
 * @param negative - Whether the value is negative.
 * @param flags - The conversion's flags.
 * @returns `-`, `+` (the `+` flag), a space (the space flag) or nothing.
 */
function sign_choose(negative: boolean, flags: string): string {
  return negative ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
}

/**
 * Formats one value by its conversion, before it is padded.
 *
 * @param spec - The conversion's spec.
 * @param value - The value.
 * @returns Its sign, its text, and whether the `0` flag may pad it.
 */
function conversion_format(spec: PrintfSpec, value: PrintfArg): PrintfField {
  const { flags, precision, conversion }: PrintfSpec = spec;
  switch (conversion) {
    case 'd': case 'i': case 'u':
      return signed_format(value, flags, precision);
    case 'x': case 'X': case 'o':
      return { sign: '', body: unsigned_format(value, conversion, flags, precision), numeric: true };
    case 'c':
      return { sign: '', body: typeof value === 'number' ? String.fromCharCode(value) : String(value).charAt(0), numeric: false };
    case 's':
      return { sign: '', body: precision !== null ? String(value).slice(0, precision) : String(value), numeric: false };
    default: {
      const n: number = Number(value);
      return { sign: sign_choose(n < 0 || Object.is(n, -0), flags), body: float_format(Math.abs(n), conversion, precision ?? 6, flags.includes('#')), numeric: true };
    }
  }
}

/**
 * Formats %d, %i or %u.
 *
 * @param value - The value, truncated toward zero.
 * @param flags - The conversion's flags.
 * @param precision - The least digits; a precision of 0 prints nothing for 0.
 * @returns Its sign and digits.
 */
function signed_format(value: PrintfArg, flags: string, precision: number | null): PrintfField {
  const n: number = Math.trunc(Number(value));
  let body: string = String(Math.abs(n));
  if (precision !== null) body = precision === 0 && n === 0 ? '' : body.padStart(precision, '0');
  return { sign: sign_choose(n < 0, flags), body, numeric: true };
}

/**
 * Formats %x, %X or %o of the value taken as 32 bits unsigned.
 *
 * @param value - The value.
 * @param conversion - x, X or o.
 * @param flags - The conversion's flags (`#` prefixes 0, 0x or 0X to a value that is not 0).
 * @param precision - The least digits.
 * @returns The digits.
 */
function unsigned_format(value: PrintfArg, conversion: string, flags: string, precision: number | null): string {
  const n: number = Math.trunc(Number(value)) >>> 0;
  let body: string = n.toString(conversion === 'o' ? 8 : 16);
  if (conversion === 'X') body = body.toUpperCase();
  if (precision !== null) body = body.padStart(precision, '0');
  if (flags.includes('#') && n !== 0) body = (conversion === 'o' ? '0' : conversion === 'x' ? '0x' : '0X') + body;
  return body;
}

/**
 * Pads a conversion's text to its field: on the right for `-`, with zeros for `0` on a number with no integer
 * precision, else with spaces on the left.
 *
 * @param spec - The conversion's spec.
 * @param field - Its text.
 * @returns The padded text.
 */
function field_pad(spec: PrintfSpec, field: PrintfField): string {
  const text: string = field.sign + field.body;
  if (text.length >= spec.width) return text;
  if (spec.left) return text.padEnd(spec.width);
  if (field.numeric && spec.flags.includes('0') && !(spec.precision !== null && 'diuxXo'.includes(spec.conversion))) return field.sign + field.body.padStart(spec.width - field.sign.length, '0');
  return text.padStart(spec.width);
}

/**
 * Formats a non-negative double in %f, %e or %g.
 *
 * @param n - A non-negative double.
 * @param conversion - The conversion letter: f F e E g G.
 * @param precision - The precision, as printf reads it.
 * @param alternate - Whether the `#` flag is set (keeps %g's trailing zeros).
 * @returns The digits, without a sign.
 */
function float_format(n: number, conversion: string, precision: number, alternate: boolean): string {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? 'nan' : 'inf';
  const lower: string = conversion.toLowerCase();
  if (lower === 'f') return fixed_formatExact(n, precision);
  if (lower === 'e') return exp_format(n, precision, conversion === 'E');
  // %g: precision 0 is 1; %e when the exponent is < -4 or >= precision.
  const p: number = precision === 0 ? 1 : precision;
  const exponent: number = n === 0 ? 0 : Math.floor(Math.log10(Number(n.toExponential(p - 1))));
  let text: string = exponent < -4 || exponent >= p ? exp_format(n, p - 1, conversion === 'G') : n.toFixed(Math.max(0, p - 1 - exponent));
  if (!alternate) {
    text = text.replace(/(\.\d*?)0+(e|E|$)/, '$1$2').replace(/\.(e|E|$)/, '$1');
  }
  return text;
}

/**
 * Formats a double as %e: d.ddde+XX, at least two exponent digits.
 *
 * @param n - A non-negative double.
 * @param precision - Digits after the point.
 * @param upper - Whether to print the `E` in upper case.
 * @returns The digits, without a sign.
 */
function exp_format(n: number, precision: number, upper: boolean): string {
  const [mantissa, exp = '0']: string[] = n.toExponential(precision).split('e');
  const e: number = Number(exp);
  const text: string = `${mantissa}e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
  return upper ? text.toUpperCase() : text;
}

/**
 * Formats a double as glibc prints %f.
 *
 * The double's exact binary value rounded to the
 * precision, an exact tie to even. (JavaScript's toFixed rounds a tie up:
 * `%.0f` of 2.5 is 2 in C and 3 in toFixed.)
 *
 * @param n - A non-negative finite double.
 * @param precision - Digits after the point.
 * @returns The digits.
 */
export function fixed_formatExact(n: number, precision: number): string {
  const view: DataView = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, n);
  const bits: bigint = view.getBigUint64(0);
  const biased: number = Number((bits >> 52n) & 0x7ffn);
  const fraction: bigint = bits & ((1n << 52n) - 1n);
  // n = mantissa * 2^exponent, exactly.
  const mantissa: bigint = biased === 0 ? fraction : fraction | (1n << 52n);
  const exponent: number = (biased === 0 ? 1 : biased) - 1075;
  const scale: bigint = 10n ** BigInt(precision);
  let digits: bigint;
  if (exponent >= 0) {
    digits = (mantissa << BigInt(exponent)) * scale;
  } else {
    const numerator: bigint = mantissa * scale;
    const denominator: bigint = 1n << BigInt(-exponent);
    digits = numerator / denominator;
    const twice: bigint = (numerator % denominator) * 2n;
    if (twice > denominator || (twice === denominator && digits % 2n === 1n)) digits += 1n;
  }
  const text: string = digits.toString().padStart(precision + 1, '0');
  return precision === 0 ? text : `${text.slice(0, text.length - precision)}.${text.slice(text.length - precision)}`;
}
