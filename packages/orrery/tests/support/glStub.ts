/**
 * @file A WebGL2 context that draws nothing, for running a real three.js
 * renderer under the test runner: every call answers enough for the renderer
 * to set itself up, compile, upload and draw, and the context counts the
 * texture uploads it was asked for.
 */

/** The uniform types three.js reads by their WebGL values. */
const KNOWN: Record<string, number> = {
  SAMPLER_2D: 0x8b5e,
  FLOAT_VEC4: 0x8b52,
};

/** What the stub context reports for the program's active uniforms. */
export interface StubUniform {
  /** The uniform's name in the shader. */
  name: string;
  /** Its WebGL type. */
  type: number;
}

/** A stub context and what it was asked to do. */
export interface GlStub {
  /** The context, as three.js takes it. */
  context: WebGL2RenderingContext;
  /** The canvas it belongs to, as three.js takes it. */
  canvas: HTMLCanvasElement;
  /** Texture uploads asked of it, in order. */
  uploads: number;
}

/**
 * Makes a stub WebGL2 context whose every program has the given uniforms.
 *
 * @param uniforms - The active uniforms every program reports.
 * @returns The context, its canvas and its upload count.
 *
 * @example
 * const gl: GlStub = gl_stub([{ name: 'dfgLUT', type: GL_SAMPLER_2D }]);
 */
export function gl_stub(uniforms: StubUniform[]): GlStub {
  const constants: Map<string, number> = new Map<string, number>(Object.entries(KNOWN));
  const names: Map<number, string> = new Map<number, string>();
  let next: number = 0x100000;
  const constant = (name: string): number => {
    let value: number | undefined = constants.get(name);
    if (value === undefined) {
      value = next++;
      constants.set(name, value);
    }
    names.set(value, name);
    return value;
  };
  const listeners: Map<string, Set<unknown>> = new Map<string, Set<unknown>>();
  const canvas = {
    width: 64,
    height: 64,
    style: {},
    addEventListener: (type: string, fn: unknown): void => { listeners.set(type, (listeners.get(type) ?? new Set<unknown>()).add(fn)); },
    removeEventListener: (type: string, fn: unknown): void => { listeners.get(type)?.delete(fn); },
    getContext: (): unknown => context,
    remove: (): void => undefined,
  };
  const stub: GlStub = { context: undefined as unknown as WebGL2RenderingContext, canvas: canvas as unknown as HTMLCanvasElement, uploads: 0 };
  const parameter = (which: number): unknown => {
    const name: string = names.get(which) ?? '';
    if (name === 'VERSION') return 'WebGL 2.0';
    if (name === 'SHADING_LANGUAGE_VERSION') return 'WebGL GLSL ES 3.00';
    if (name === 'VIEWPORT' || name === 'SCISSOR_BOX') return new Int32Array([0, 0, 64, 64]);
    if (name === 'MAX_TEXTURE_SIZE' || name === 'MAX_CUBE_MAP_TEXTURE_SIZE' || name === 'MAX_RENDERBUFFER_SIZE') return 4096;
    if (name.endsWith('VECTORS')) return 1024;
    return 16;
  };
  const calls: Record<string, (...args: unknown[]) => unknown> = {
    getParameter: (which: unknown): unknown => parameter(which as number),
    getExtension: (name: unknown): object | null => (name === 'WEBGL_lose_context' ? { loseContext: (): void => undefined } : name === 'EXT_color_buffer_float' ? {} : null),
    getSupportedExtensions: (): string[] => [],
    getContextAttributes: (): object => ({ alpha: true, antialias: false, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default' }),
    getShaderPrecisionFormat: (): object => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getShaderParameter: (): boolean => true,
    getShaderInfoLog: (): string => '',
    getProgramInfoLog: (): string => '',
    getProgramParameter: (_program: unknown, which: unknown): unknown => {
      const name: string = names.get(which as number) ?? '';
      if (name === 'ACTIVE_UNIFORMS') return uniforms.length;
      if (name === 'ACTIVE_ATTRIBUTES') return 0;
      return true;
    },
    getActiveUniform: (_program: unknown, index: unknown): unknown => ({ ...uniforms[index as number], size: 1 }),
    getUniformLocation: (): object => ({}),
    getAttribLocation: (): number => -1,
    isContextLost: (): boolean => false,
    texImage2D: (): void => { stub.uploads++; },
    texSubImage2D: (): void => { stub.uploads++; },
  };
  const context: unknown = new Proxy({ canvas, drawingBufferWidth: 64, drawingBufferHeight: 64 }, {
    get: (target: Record<string, unknown>, key: string | symbol): unknown => {
      if (typeof key !== 'string') return undefined;
      if (key in target) return target[key];
      if (key in calls) return calls[key];
      if (/^[A-Z0-9_]+$/.test(key)) return constant(key);
      if (key.startsWith('create')) return (): object => ({});
      return (): undefined => undefined;
    },
  });
  stub.context = context as WebGL2RenderingContext;
  return stub;
}

/** The WebGL value of a 2D sampler uniform. */
export const GL_SAMPLER_2D: number = KNOWN.SAMPLER_2D;
