import type { AriaAttachmentPayload } from '../api/aria';
import { safeRandomUuid } from '../api/client';

export const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'];
export const ALLOWED_TEXT_EXTENSIONS = ['.txt', '.md', '.json', '.yaml', '.yml', '.csv', '.log'];
export const MAX_ATTACHMENTS = 5;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const DOWNSCALE_EDGE = 2048;
const DOWNSCALE_BYTES = 1.5 * 1024 * 1024;

const TEXT_MIME_BY_EXTENSION: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.csv': 'text/csv',
  '.log': 'text/plain',
};

const TEXT_MIME_TYPES = new Set(Object.values(TEXT_MIME_BY_EXTENSION));

export interface PendingImage {
  id: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
  previewUrl: string;
  bytes: number;
  kind?: 'image' | 'text';
  textPreview?: string;
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot < 0 ? '' : filename.slice(dot).toLowerCase();
}

export function isImageMime(mimeType: string): boolean {
  return ALLOWED_MIME.includes(mimeType.toLowerCase());
}

export function isTextAttachment(file: File): boolean {
  return ALLOWED_TEXT_EXTENSIONS.includes(extensionOf(file.name));
}

export function isTextMime(mimeType: string): boolean {
  return TEXT_MIME_TYPES.has(mimeType.toLowerCase());
}

/** The canonical MIME sent to the backend for a supported file, or null when unsupported. */
export function mimeForFile(file: File): string | null {
  const declared = (file.type || '').toLowerCase();
  if (isImageMime(declared)) return declared;
  if (isTextAttachment(file)) {
    return TEXT_MIME_BY_EXTENSION[extensionOf(file.name)] ?? 'text/plain';
  }
  if (isTextMime(declared)) return declared;
  return null;
}

export function rejectionFor(files: File[]): string | null {
  if (files.length > MAX_ATTACHMENTS) return `At most ${MAX_ATTACHMENTS} attachments per turn.`;
  for (const file of files) {
    const declared = (file.type || '').toLowerCase();
    if (isImageMime(declared)) {
      if (file.size > MAX_IMAGE_BYTES) return 'Each image must be at most 4 MB.';
      continue;
    }
    if (isTextAttachment(file)) {
      if (file.size > MAX_TEXT_BYTES) return 'Each text file must be at most 1 MB.';
      continue;
    }
    return 'Attachments must be images (JPEG, PNG, WebP) or text files (.txt, .md, .json, .yaml, .yml, .csv, .log).';
  }
  return null;
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? '');
      resolve(value.slice(value.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('attachment read failed'));
    reader.readAsDataURL(blob);
  });
}

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('text read failed'));
    reader.readAsText(blob);
  });
}

async function loadBitmap(file: File): Promise<{ source: CanvasImageSource; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  return { source: bitmap, width: bitmap.width, height: bitmap.height };
}

/** The redraw target: never upscale; only the over-2048 edge shrinks. */
export function redrawTarget(
  width: number,
  height: number,
  encodedBytes: number,
): { redraw: boolean; width: number; height: number } {
  const longest = Math.max(width, height);
  const redraw = longest > DOWNSCALE_EDGE || encodedBytes > DOWNSCALE_BYTES;
  if (!redraw) return { redraw, width, height };
  const scale = Math.min(1, DOWNSCALE_EDGE / longest);
  return {
    redraw,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export async function prepareImage(file: File): Promise<PendingImage> {
  const image = await loadBitmap(file);
  const target = redrawTarget(image.width, image.height, file.size);
  let blob: Blob = file;
  let width = image.width;
  let height = image.height;
  let mimeType = file.type;
  if (target.redraw) {
    width = target.width;
    height = target.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas unavailable');
    context.drawImage(image.source, 0, 0, width, height);
    blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('encode failed'))),
        'image/jpeg', 0.85));
    mimeType = 'image/jpeg';
  }
  if ('close' in image.source && typeof image.source.close === 'function') image.source.close();
  return {
    id: safeRandomUuid(),
    filename: target.redraw ? file.name.replace(/\.[^.]+$/, '') + '.jpg' : file.name,
    mimeType,
    dataBase64: await readBase64(blob),
    width,
    height,
    previewUrl: URL.createObjectURL(blob),
    bytes: blob.size,
    kind: 'image',
  };
}

export async function prepareTextFile(file: File): Promise<PendingImage> {
  const mimeType = TEXT_MIME_BY_EXTENSION[extensionOf(file.name)]
    ?? ((file.type || '').toLowerCase() || 'text/plain');
  const text = await readText(file);
  const textPreview = text.replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    id: safeRandomUuid(),
    filename: file.name,
    mimeType,
    dataBase64: await readBase64(file),
    previewUrl: URL.createObjectURL(file),
    bytes: file.size,
    kind: 'text',
    textPreview,
  };
}

export async function prepareAttachment(file: File): Promise<PendingImage> {
  const declared = (file.type || '').toLowerCase();
  if (isImageMime(declared)) return prepareImage(file);
  if (isTextAttachment(file)) return prepareTextFile(file);
  throw new Error('Unsupported attachment');
}

export function toPayload(images: PendingImage[]): AriaAttachmentPayload[] {
  return images.map((image) => ({
    mimeType: image.mimeType,
    filename: image.filename,
    dataBase64: image.dataBase64,
    ...(image.width !== undefined ? { width: image.width } : {}),
    ...(image.height !== undefined ? { height: image.height } : {}),
  }));
}
