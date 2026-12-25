import { describe, expect, it } from 'vitest';
import { safeHttpUrl } from '../safeHttpUrl';

describe('safeHttpUrl', () => {
  it('accepts http and https URLs and normalises them via URL', () => {
    expect(safeHttpUrl('https://example.com/deploy/42')).toBe('https://example.com/deploy/42');
    expect(safeHttpUrl('http://example.com/status?a=1#top')).toBe('http://example.com/status?a=1#top');
    expect(safeHttpUrl('https://example.com')).toBe('https://example.com/');
    expect(safeHttpUrl('HTTPS://Example.COM/Case')).toBe('https://example.com/Case');
  });

  it('trims surrounding whitespace before validating', () => {
    expect(safeHttpUrl('  https://example.com/trim  ')).toBe('https://example.com/trim');
    expect(safeHttpUrl('\n\thttp://example.com/x\n')).toBe('http://example.com/x');
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com/file',
  ])('rejects unsafe scheme %s', (url) => {
    expect(safeHttpUrl(url)).toBeNull();
  });

  it.each([
    '/relative/path',
    'relative/path',
    '//example.com/protocol-relative',
    'http://',
    'not a url',
    '://bad',
    '',
    '   ',
    '\n\t',
  ])('rejects blank, relative or malformed input %j', (url) => {
    expect(safeHttpUrl(url)).toBeNull();
  });

  it('rejects nullish and non-string input', () => {
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl(42 as unknown as string)).toBeNull();
    expect(safeHttpUrl({ href: 'https://example.com' } as unknown as string)).toBeNull();
  });
});
