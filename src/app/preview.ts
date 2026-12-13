import type { AnyCanvas } from '../engine/render/canvas';

/** Raster previews shown while a filter dialog is open; never written into the document. */
export const previewMap = new Map<string, AnyCanvas>();

/** previewMap key of the Quick Mask (a filter dialog's preview of the mask, drawn as its red overlay) */
export const QUICK_MASK_PREVIEW = '\u0000quickMask';
