import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { FormativeDocument } from '../document/types';
import { FORMAT_VERSION } from '../document/types';
import { referencedAssets, referencedRasters, removeNodes, validateDocument } from '../document/tree';
import { checkDocumentSchema } from './schema';
import { Surface } from '../../engine/raster/surface';
import { decodeSurface, encodeSurface } from './rasterCodec';
import { sha256Hex } from './hash';
import { FutureFormatError, migrate } from './migrations';

export const MIME = 'application/vnd.formative+zip';
export const EXTENSION = '.formative';

export interface Manifest {
  format: 'formative';
  formatVersion: number;
  appVersion: string;
  documentId: string;
  name: string;
  created: string;
  modified: string;
  entries: Record<string, { sha256: string; size: number }>;
  preview: string | null;
}

export interface AssetBlob {
  id: string;
  bytes: Uint8Array;
}

export interface PackageInput {
  doc: FormativeDocument;
  rasters: (id: string) => Surface | undefined;
  assets: (id: string) => Uint8Array | undefined;
  preview?: Uint8Array | null;
  appVersion: string;
  /** deflate level (0 = store, 1 = fast autosave, 6 = default) */
  level?: 0 | 1 | 6 | 9;
}

export class PackageError extends Error {
  constructor(message: string, readonly code: 'not-formative' | 'corrupt' | 'too-large' | 'future-version' | 'invalid' | 'missing') {
    super(message);
  }
}

/** Limits that defend against zip bombs and absurd files (§54). */
export const LIMITS = {
  maxEntries: 20000,
  maxEntryBytes: 1024 * 1024 * 1024,
  maxTotalBytes: 3 * 1024 * 1024 * 1024,
  maxDocumentJsonBytes: 256 * 1024 * 1024,
};

/**
 * Recoverable dangling references: a pixel layer whose raster record is
 * missing gets an empty one (its pixels come back transparent), a layer mask
 * whose pixels are missing is removed, and an image whose asset record is
 * missing is removed. Each repair is reported to the user.
 */
function repairReferences(doc: FormativeDocument, warnings: string[]): FormativeDocument {
  let rasters = doc.rasters;
  let nodes = doc.nodes;
  const drop: string[] = [];
  for (const n of Object.values(doc.nodes)) {
    if (n.type === 'raster' && !rasters[n.rasterId]) {
      rasters = { ...rasters, [n.rasterId]: { id: n.rasterId, width: n.width, height: n.height, channels: 4 } };
      warnings.push(`Pixel data of “${n.name}” is missing; the layer was kept but is empty.`);
    }
    if (n.mask && !rasters[n.mask.rasterId]) {
      nodes = { ...nodes, [n.id]: { ...nodes[n.id], mask: null } };
      warnings.push(`The layer mask of “${n.name}” is missing and was removed.`);
    }
    if (n.type === 'image' && !doc.assets[n.assetId]) {
      drop.push(n.id);
      warnings.push(`The image “${n.name}” refers to a missing file and was removed.`);
    }
  }
  let out = rasters === doc.rasters && nodes === doc.nodes ? doc : { ...doc, rasters, nodes };
  if (drop.length) out = removeNodes(out, drop);
  return out;
}

/** Serialize a document and its resources into a .formative package. */
export async function writePackage(input: PackageInput): Promise<Uint8Array> {
  const { doc } = input;
  // never write a file this build would refuse to open again
  const schema = checkDocumentSchema(doc);
  if (schema.length) throw new PackageError(`Refusing to save a document with invalid data: ${schema[0]}`, 'invalid');
  const issues = validateDocument(doc);
  if (issues.length) throw new PackageError(`Refusing to save an invalid document: ${issues[0].message}`, 'invalid');
  const files: Record<string, Uint8Array> = {};
  const rasterIds = referencedRasters(doc);
  for (const id of rasterIds) {
    const s = input.rasters(id);
    if (!s) throw new PackageError(`Raster ${id} is not loaded`, 'missing');
    files[`rasters/${id}.bin`] = encodeSurface(s);
  }
  const assetIds = referencedAssets(doc);
  const assets: FormativeDocument['assets'] = {};
  for (const id of assetIds) {
    const meta = doc.assets[id];
    const bytes = input.assets(id);
    if (!meta || !bytes) throw new PackageError(`Asset ${id} is not loaded`, 'missing');
    // content-addressed: identical images share one entry (§53.1)
    files[`assets/${meta.sha256}`] = bytes;
    assets[id] = meta;
  }
  const rasters: FormativeDocument['rasters'] = {};
  for (const id of rasterIds) rasters[id] = doc.rasters[id];
  const cleanDoc: FormativeDocument = { ...doc, assets, rasters, formatVersion: FORMAT_VERSION };
  files['document.json'] = strToU8(JSON.stringify(cleanDoc));
  if (input.preview) files['preview.png'] = input.preview;
  const entries: Manifest['entries'] = {};
  for (const [path, bytes] of Object.entries(files)) entries[path] = { sha256: await sha256Hex(bytes), size: bytes.byteLength };
  const manifest: Manifest = {
    format: 'formative',
    formatVersion: FORMAT_VERSION,
    appVersion: input.appVersion,
    documentId: doc.id,
    name: doc.name,
    created: doc.created,
    modified: doc.modified,
    entries,
    preview: input.preview ? 'preview.png' : null,
  };
  const level = input.level ?? 6;
  const zip: Zippable = {
    mimetype: [strToU8(MIME), { level: 0 }],
    'manifest.json': [strToU8(JSON.stringify(manifest, null, 1)), { level: 6 }],
  };
  for (const [path, bytes] of Object.entries(files)) {
    const already = path.startsWith('assets/') || path === 'preview.png';
    zip[path] = [bytes, { level: already ? 0 : level }];
  }
  return zipSync(zip);
}

export interface LoadedPackage {
  doc: FormativeDocument;
  rasters: Map<string, Surface>;
  /** asset id → bytes */
  assets: Map<string, Uint8Array>;
  manifest: Manifest;
  preview: Uint8Array | null;
  /** non-fatal problems (recovered) */
  warnings: string[];
  migratedFrom: number | null;
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

export function looksLikePackage(bytes: Uint8Array): boolean {
  return bytes.length > 4 && ZIP_MAGIC.every((m, i) => bytes[i] === m);
}

/** Read and verify a .formative package. Never partially mutates caller state. */
export async function readPackage(bytes: Uint8Array): Promise<LoadedPackage> {
  if (!looksLikePackage(bytes)) throw new PackageError('Not a FORMATIVE file (missing ZIP signature)', 'not-formative');
  let entryCount = 0;
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        entryCount++;
        total += f.originalSize;
        if (entryCount > LIMITS.maxEntries) throw new PackageError('Too many entries in package', 'too-large');
        if (f.originalSize > LIMITS.maxEntryBytes || total > LIMITS.maxTotalBytes) throw new PackageError('Package expands beyond safe limits', 'too-large');
        if (f.name.includes('..') || f.name.startsWith('/')) throw new PackageError('Unsafe path in package', 'corrupt');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof PackageError) throw e;
    throw new PackageError(`Package is damaged: ${(e as Error).message}`, 'corrupt');
  }
  const mt = files['mimetype'];
  if (!mt || strFromU8(mt) !== MIME) throw new PackageError('Not a FORMATIVE file (bad mimetype)', 'not-formative');
  const mf = files['manifest.json'];
  if (!mf) throw new PackageError('Manifest missing', 'corrupt');
  let manifest: Manifest;
  try {
    manifest = JSON.parse(strFromU8(mf));
  } catch {
    throw new PackageError('Manifest is not valid JSON', 'corrupt');
  }
  if (manifest.format !== 'formative' || typeof manifest.formatVersion !== 'number' || typeof manifest.entries !== 'object') throw new PackageError('Manifest is malformed', 'corrupt');
  if (manifest.formatVersion > FORMAT_VERSION) throw new PackageError(new FutureFormatError(manifest.formatVersion).message, 'future-version');

  const warnings: string[] = [];
  const verify = async (path: string): Promise<boolean> => {
    const e = manifest.entries[path];
    const data = files[path];
    if (!e || !data) return false;
    if (data.byteLength !== e.size) return false;
    return (await sha256Hex(data)) === e.sha256;
  };
  if (!(await verify('document.json'))) throw new PackageError('Document data failed its integrity check', 'corrupt');
  const djson = files['document.json'];
  if (djson.byteLength > LIMITS.maxDocumentJsonBytes) throw new PackageError('Document data too large', 'too-large');
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(strFromU8(djson));
  } catch {
    throw new PackageError('Document data is not valid JSON', 'corrupt');
  }
  const fromVersion = typeof raw.formatVersion === 'number' ? raw.formatVersion : manifest.formatVersion;
  let migratedFrom: number | null = null;
  try {
    const m = migrate(raw, fromVersion);
    raw = m.doc;
    if (m.applied.length) migratedFrom = fromVersion;
  } catch (e) {
    throw new PackageError((e as Error).message, e instanceof FutureFormatError ? 'future-version' : 'corrupt');
  }
  // every field must have the right type before anything else touches the data
  const schema = checkDocumentSchema(raw);
  if (schema.length) throw new PackageError(`Document data is invalid: ${schema[0]}${schema.length > 1 ? ` (and ${schema.length - 1} more problem${schema.length > 2 ? 's' : ''})` : ''}`, 'corrupt');
  let doc = raw as unknown as FormativeDocument;
  const issues = validateDocument(doc);
  const structural = issues.filter((i) => !['missing-asset', 'missing-raster', 'missing-mask'].includes(i.code));
  if (structural.length) throw new PackageError(`Document structure is invalid: ${structural[0].message}`, 'corrupt');
  doc = repairReferences(doc, warnings);
  const remaining = validateDocument(doc);
  if (remaining.length) throw new PackageError(`Document structure is invalid: ${remaining[0].message}`, 'corrupt');

  const rasters = new Map<string, Surface>();
  for (const [id, meta] of Object.entries(doc.rasters ?? {})) {
    const path = `rasters/${id}.bin`;
    if (!(await verify(path))) {
      warnings.push(`Pixel data for raster ${id} was damaged and has been replaced with a transparent layer.`);
      rasters.set(id, new Surface(meta.width, meta.height, meta.channels, meta.channels === 1 ? 255 : 0));
      continue;
    }
    try {
      rasters.set(id, decodeSurface(files[path], meta));
    } catch (e) {
      warnings.push(`Raster ${id}: ${(e as Error).message}; replaced with a transparent layer.`);
      rasters.set(id, new Surface(meta.width, meta.height, meta.channels, meta.channels === 1 ? 255 : 0));
    }
  }
  const assets = new Map<string, Uint8Array>();
  for (const [id, meta] of Object.entries(doc.assets ?? {})) {
    const path = `assets/${meta.sha256}`;
    if (!(await verify(path))) {
      warnings.push(`Embedded file “${meta.name}” is missing or damaged.`);
      continue;
    }
    assets.set(id, files[path]);
  }
  const preview = manifest.preview && files[manifest.preview] ? files[manifest.preview] : null;
  return { doc, rasters, assets, manifest, preview, warnings, migratedFrom };
}
