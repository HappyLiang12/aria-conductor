import { describe, expect, it, vi, beforeAll } from 'vitest';
import {
  ALLOWED_MIME,
  MAX_ATTACHMENTS,
  MAX_TEXT_BYTES,
  mimeForFile,
  prepareTextFile,
  redrawTarget,
  rejectionFor,
} from '../ariaAttachments';

function file(name: string, type: string, size = 1024): File {
  return new File([new Uint8Array(size)], name, { type });
}

beforeAll(() => {
  if (typeof URL.createObjectURL !== 'function') {
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
  }
});

describe('ariaAttachments', () => {
  it('accepts the three image types within the limits', () => {
    expect(ALLOWED_MIME).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(rejectionFor([file('a.jpg', 'image/jpeg'), file('b.png', 'image/png')])).toBeNull();
  });

  it('accepts text, markdown, JSON, YAML, CSV and log files by extension', () => {
    for (const ext of ['.txt', '.md', '.json', '.yaml', '.yml', '.csv', '.log']) {
      expect(rejectionFor([file(`notes${ext}`, '')])).toBeNull();
    }
    expect(mimeForFile(file('a.md', ''))).toBe('text/markdown');
    expect(mimeForFile(file('a.json', ''))).toBe('application/json');
    expect(mimeForFile(file('a.yml', ''))).toBe('application/yaml');
    expect(mimeForFile(file('a.csv', ''))).toBe('text/csv');
    expect(mimeForFile(file('a.log', ''))).toBe('text/plain');
  });

  it('rejects PDFs with the supported-types copy', () => {
    expect(rejectionFor([file('d.pdf', 'application/pdf')]))
      .toBe('Attachments must be images (JPEG, PNG, WebP) or text files (.txt, .md, .json, .yaml, .yml, .csv, .log).');
  });

  it('rejects more than five attachments', () => {
    const files = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => file(`i${i}.jpg`, 'image/jpeg'));
    expect(rejectionFor(files)).toBe('At most 5 attachments per turn.');
  });

  it('rejects an image over four mebibytes before downscaling', () => {
    expect(rejectionFor([file('big.jpg', 'image/jpeg', 4 * 1024 * 1024 + 1)]))
      .toBe('Each image must be at most 4 MB.');
  });

  it('rejects a text file over one mebibyte', () => {
    expect(rejectionFor([file('big.md', 'text/markdown', MAX_TEXT_BYTES + 1)]))
      .toBe('Each text file must be at most 1 MB.');
  });

  it('prepares a text attachment with canonical mime, base64 and a text preview', async () => {
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = vi.fn(() => 'blob:test');
    }
    const prepared = await prepareTextFile(
      new File(['hello\n  world'], 'notes.md', { type: '' }),
    );
    expect(prepared.filename).toBe('notes.md');
    expect(prepared.mimeType).toBe('text/markdown');
    expect(prepared.kind).toBe('text');
    expect(prepared.textPreview).toBe('hello world');
    expect(prepared.dataBase64).toBeTruthy();
    expect(prepared.bytes).toBe(13);
  });

  it('shrinks only the over-2048 edge', () => {
    expect(redrawTarget(4096, 1024, 1024)).toEqual({ redraw: true, width: 2048, height: 512 });
  });

  it('re-encodes a heavy small image without upscaling it', () => {
    expect(redrawTarget(1500, 1000, 2 * 1024 * 1024)).toEqual({
      redraw: true, width: 1500, height: 1000,
    });
  });

  it('keeps a light in-range image untouched', () => {
    expect(redrawTarget(1200, 800, 1024)).toEqual({ redraw: false, width: 1200, height: 800 });
  });
});
