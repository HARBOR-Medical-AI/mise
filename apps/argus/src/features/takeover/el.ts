/**
 * @file The element maker every takeover screen draws with: the frame, the
 * script screen, the VM controller and the TD controller.
 *
 * Key components:
 * - `el`: an element of a tag, with its classes and its text.
 *
 * Typical usage:
 * ```ts
 * const title: HTMLElement = el('span', 'tdc-section-title', 'SIZE');
 * ```
 *
 * An empty class names no class attribute; a caller that has always drawn
 * `class=""` (the TD controller's bare boxes) sets it after.
 *
 * Dependencies: the DOM.
 *
 * @module
 */

/**
 * Makes an element with a class and optional text.
 *
 * @param tag - The tag.
 * @param className - The class attribute, whole; `''` sets none.
 * @param text - Text content, when any.
 * @returns The element.
 *
 * @example
 * ```ts
 * const pill: HTMLButtonElement = el('button', 'tdc-pill', 'RUN');
 * ```
 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node: HTMLElementTagNameMap[K] = document.createElement(tag);
  if (className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
