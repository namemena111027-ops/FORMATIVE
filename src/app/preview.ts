import type { AnyCanvas } from '../engine/render/canvas';

/** Raster previews shown while a filter dialog is open; never written into the document. */
export const previewMap = new Map<string, AnyCanvas>();
