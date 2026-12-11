/**
 * @file The CARDS and PREVIEW views of the files pane: a card per entry, a preview's thumbnail (an image, a text's head, a pipeline's glimpse, a DICOM series' mark) loaded once its card scrolls into view. Each paint of the cards wakes them with an observer of its own; the pane lets the last one go when it draws again. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `FileCards`: the cards, their previews, the observer that wakes them.
 *
 * Typical usage:
 * ```ts
 * this.cards.cards_paint(block, into);
 * ```
 *
 * Dependencies: the panel's face (`FilesFace`), the entries (entries.ts).
 *
 * @module
 */
import { type FsListingEntry, type FileRow, HOME_GLYPH, TYPE_GLYPHS, TEXT_EXTENSIONS, PREVIEW_TEXT_MAX_BYTES, PREVIEW_HEAD_BYTES, PREVIEW_IMAGE_MAX_BYTES, PREVIEW_CACHE_MAX, extension_isImage, extension_parse, text_isBinary, type PreviewProvider, type GlimpseNode, GLIMPSE_NODE_MAX, graphSvg_build, type FileAction, actionKind_derive, entryLook_derive, entry_isFolder, path_join } from './entries.js';
import type { FilesFace } from './face.js';
import { size_format } from '../dag/roster.js';
import { DICOM_FILE_PATTERN, SERIES_FOLDER_PATTERN } from '../image/engine.js';
import type { ListingBlock } from '../roster/declaration.js';

/**
 * The files pane's cards and previews: a card per entry, a preview woken as it scrolls into view.
 *
 * @example
 * ```ts
 * private readonly cards: FileCards = new FileCards(this.face);
 * ```
 */
export class FileCards {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: FilesFace) {}

  /**
   * The cards are drawn again: the observer of the last paint is let go, and the next card asks for a new one.
   *
   * @example
   * ```ts
   * this.cards.observer_drop();
   * ```
   */
  public observer_drop(): void {
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
  }

  /** Text heads already read, by path. */
  private readonly headCache: Map<string, string> = new Map();

  /** Watches preview cards scroll into view; only then do they fetch. */
  public thumbObserver: IntersectionObserver | null = null;

  /**
   * Paints one block as cards (or cards with previews): the projection is
   * a mode, so the same rows, the same order and the same activation are
   * drawn another way. The rows arrive from the façade already ordered.
   *
   * @param block - The block, its rows already sorted and filtered.
   * @param into - The block's section element.
   *
   * @example
   * ```ts
   * this.cards.cards_paint(block, into);
   * ```
   */
  public cards_paint(block: ListingBlock<FileRow>, into: HTMLElement): void {
    const withPreview: boolean = this.face.viewMode === 'preview';
    const cards: HTMLElement = document.createElement('div');
    cards.className = withPreview ? 'files-cards files-previews' : 'files-cards';
    for (const lead of block.lead ?? []) {
      const up: HTMLElement = document.createElement('article');
      up.className = lead.home === true ? 'files-card files-card-up files-card-home files-activatable' : 'files-card files-card-up files-activatable';
      up.textContent = lead.home === true ? `${HOME_GLYPH} ~` : '▴ ..';
      up.addEventListener('click', (): void => this.face.action_send({ kind: 'dir', path: lead.path }));
      cards.appendChild(up);
    }
    const parentPath: string = block.key;
    for (const row of block.rows) cards.appendChild(this.card_build(parentPath, row.entry, withPreview));
    into.appendChild(cards);
  }

  /**
   * One entry as a card: the kind as its badge, the name as its title, the
   * owner and date beneath, the size at the right. Activates like a row.
   * With previews, the card leads with a glimpse of its content.
   *
   * @param parentPath - The listed directory.
   * @param item - The entry.
   * @param withPreview - Whether to lead with a content glimpse.
   * @returns The card element.
   */
  private card_build(parentPath: string, item: FsListingEntry, withPreview: boolean = false): HTMLElement {
    const card: HTMLElement = document.createElement('article');
    card.className = `files-card files-type-${entryLook_derive(item)}`;
    if (withPreview) card.appendChild(this.thumb_build(path_join(parentPath, item.name), item));
    const head: HTMLElement = document.createElement('div');
    head.className = 'files-card-head';
    const badge: HTMLSpanElement = document.createElement('span');
    badge.className = 'files-card-badge';
    badge.textContent = item.type.toUpperCase();
    const size: HTMLSpanElement = document.createElement('span');
    size.className = 'files-card-size';
    size.textContent = entry_isFolder(item) || item.size === 0 ? '' : size_format(item.size, { bare: true });
    head.append(badge, size);
    const title: HTMLElement = document.createElement('div');
    title.className = 'files-card-title';
    title.textContent = item.name;
    const meta: HTMLElement = document.createElement('div');
    meta.className = 'files-card-meta';
    const owner: HTMLSpanElement = document.createElement('span');
    owner.textContent = item.owner;
    const date: HTMLSpanElement = document.createElement('span');
    date.textContent = item.date.slice(0, 10);
    meta.append(owner, date);
    card.append(head, title, meta);
    if (item.type === 'link' && item.target !== undefined) {
      const target: HTMLElement = document.createElement('div');
      target.className = 'files-card-target';
      target.textContent = `→ ${item.target}`;
      target.title = item.target;
      card.appendChild(target);
    }
    const path: string = path_join(parentPath, item.name);
    const kind: FileAction['kind'] | null = actionKind_derive(item);
    if (kind !== null) {
      card.classList.add('files-activatable');
      card.addEventListener('click', (): void => this.face.action_send({ kind, path }));
    }
    return card;
  }

  /**
   * A pipeline's thumbnail: its glimpse, drawn once its card scrolls into view; a count when it is too large to draw,
   * its glyph when it has none.
   *
   * @param thumb - The thumbnail.
   * @param path - The pipeline's path.
   * @param glyph - Puts the type's glyph back.
   * @param binProvider - What reads the pipeline's glimpse.
   *
   * @example
   * ```ts
   * this.pipelineThumb_wire(thumb, path, glyph, this.face.preview);
   * ```
   */
  private pipelineThumb_wire(thumb: HTMLElement, path: string, glyph: () => void, binProvider: PreviewProvider): void {
    thumb.classList.add('thumb-wait');
    thumb.textContent = TYPE_GLYPHS.pipeline;
    const loadBin = (): void => {
      void binProvider.pipelineGlimpse(path).then((nodes: GlimpseNode[] | null): void => {
        thumb.classList.remove('thumb-wait');
        if (nodes === null || nodes.length === 0) { glyph(); return; }
        if (nodes.length > GLIMPSE_NODE_MAX) { thumb.textContent = `${nodes.length} NODES`; thumb.classList.add('thumb-count'); return; }
        thumb.replaceChildren(graphSvg_build(nodes));
      }).catch((): void => { thumb.classList.remove('thumb-wait'); glyph(); });
    };
    this.thumbObserver_get().observe(thumb);
    thumb.addEventListener('files:thumb-seen', loadBin, { once: true });
  }

  /**
   * Builds the modality mark (`DCM` and any series description) for a DICOM
   * series folder or DICOM file.
   *
   * @param thumb - The card's thumbnail element.
   * @param name - The entry's name.
   * @returns The populated thumbnail element.
   */
  private seriesThumb_build(thumb: HTMLElement, name: string): HTMLElement {
    thumb.classList.add('thumb-series');
    const mark: HTMLSpanElement = document.createElement('span');
    mark.className = 'thumb-series-mark';
    mark.textContent = 'DCM';
    const description: string | undefined = /^\d+-(.*)-[0-9a-f]{7}$/.exec(name)?.[1];
    thumb.replaceChildren(mark);
    if (description !== undefined) {
      const text: HTMLSpanElement = document.createElement('span');
      text.className = 'thumb-series-text';
      text.textContent = description.replace(/_/g, ' ');
      thumb.appendChild(text);
    }
    return thumb;
  }

  /**
   * Arms an image or text-head thumbnail to fetch its preview once the card
   * scrolls into view.
   *
   * @param thumb - The card's thumbnail element.
   * @param path - The entry's path.
   * @param item - The entry, whose name is read for the image alt text when loaded.
   * @param isImage - True to fetch an image URL, false to fetch the text head.
   * @param glyph - Restores the entry kind's glyph when the preview is empty or fails.
   * @param provider - The preview provider.
   */
  private fileThumb_wire(
    thumb: HTMLElement,
    path: string,
    item: FsListingEntry,
    isImage: boolean,
    glyph: () => void,
    provider: PreviewProvider,
  ): void {
    thumb.classList.add('thumb-wait');
    thumb.textContent = TYPE_GLYPHS.file;
    const thumb_load = (): void => {
      if (isImage) {
        const image: HTMLImageElement = document.createElement('img');
        image.alt = item.name;
        image.addEventListener('load', (): void => { thumb.classList.remove('thumb-wait'); });
        image.addEventListener('error', (): void => { thumb.classList.remove('thumb-wait'); glyph(); });
        image.src = provider.imageUrl(path);
        thumb.replaceChildren(image);
        return;
      }
      void provider.textHead(path, PREVIEW_HEAD_BYTES).then((head: string): void => {
        if (this.headCache.size >= PREVIEW_CACHE_MAX) this.headCache.clear();
        this.headCache.set(path, head);
        thumb.classList.remove('thumb-wait');
        if (head.trim() === '' || text_isBinary(head)) { glyph(); return; }
        const pre: HTMLPreElement = document.createElement('pre');
        pre.textContent = head;
        thumb.replaceChildren(pre);
      }).catch((): void => { thumb.classList.remove('thumb-wait'); glyph(); });
    };
    this.thumbObserver_get().observe(thumb);
    thumb.addEventListener('files:thumb-seen', thumb_load, { once: true });
  }

  /**
   * The glimpse a preview card leads with: an image served natively, the
   * head of a text file, or the kind's glyph when nothing renders (a
   * directory, a plugin, a DICOM file, a text file too large to read for
   * a thumbnail). Images and heads are fetched only once the card is on
   * screen; heads are remembered per path.
   *
   * @param path - The entry's path.
   * @param item - The entry.
   * @returns The thumbnail element, armed to fetch when seen.
   */
  private thumb_build(path: string, item: FsListingEntry): HTMLElement {
    const thumb: HTMLElement = document.createElement('div');
    thumb.className = 'files-card-thumb';
    const glyph = (): void => { thumb.textContent = TYPE_GLYPHS[entryLook_derive(item)]; };
    // A DICOM series (a folder named as oxidicom names one) or one of its
    // files shows a modality glyph, never a thumbnail: a thumbnail would
    // cost a fetch and a decode per card, and the glyph says what a card
    // needs to say — this opens as an image.
    if (SERIES_FOLDER_PATTERN.test(item.name) || DICOM_FILE_PATTERN.test(item.name)) {
      return this.seriesThumb_build(thumb, item.name);
    }
    if (this.face.preview === null || !(item.type === 'file' || item.type === 'plugin' || item.type === 'pipeline')) {
      glyph();
      return thumb;
    }
    if (item.type === 'plugin') {
      // A plugin IS a graph — the one-node case — so its card carries that
      // node, drawn by the same layout a pipeline's card uses. It costs no
      // fetch: a plugin has one node whatever it turns out to declare, and
      // the card used to spend a `cat` per entry to print a paragraph.
      thumb.replaceChildren(graphSvg_build([{ id: path, parentIds: [] }]));
      return thumb;
    }
    if (item.type === 'pipeline') {
      this.pipelineThumb_wire(thumb, path, glyph, this.face.preview);
      return thumb;
    }
    const cached: string | undefined = this.headCache.get(path);
    if (cached !== undefined) {
      const pre: HTMLPreElement = document.createElement('pre');
      pre.textContent = cached;
      thumb.appendChild(pre);
      return thumb;
    }
    const isImage: boolean = extension_isImage(path) && item.size <= PREVIEW_IMAGE_MAX_BYTES;
    // A file with no extension (a node's log, params, status) is read as
    // text until its head proves otherwise.
    const extension: string = extension_parse(path);
    const isText: boolean = (extension === '' || TEXT_EXTENSIONS.has(extension)) && item.size <= PREVIEW_TEXT_MAX_BYTES;
    if (!isImage && !isText) {
      glyph();
      return thumb;
    }
    this.fileThumb_wire(thumb, path, item, isImage, glyph, this.face.preview);
    return thumb;
  }

  /** The observer that wakes a preview card when it scrolls into view. */
  private thumbObserver_get(): IntersectionObserver {
    if (this.thumbObserver === null) {
      this.thumbObserver = new IntersectionObserver((entries: IntersectionObserverEntry[]): void => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          this.thumbObserver?.unobserve(entry.target);
          entry.target.dispatchEvent(new CustomEvent('files:thumb-seen'));
        }
      }, { root: this.face.container, rootMargin: '25%' });
    }
    return this.thumbObserver;
  }
}
