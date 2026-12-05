import { describe, expect, it } from 'vitest';
import { contrast, ruleFor, token } from './cssTestUtils';

/**
 * L1 from the live UI QA (2026-12): the placeholder measured 4.4247:1
 * (rgb(107,118,153) on rgb(7,11,24)). The token must clear 4.5:1 on every
 * composer surface; the ratio is computed from the authored hex values rather
 * than restated.
 */
describe('Aria composer placeholder contrast (L1)', () => {
  it('uses a placeholder token that clears 4.5:1 on every composer surface', () => {
    const rule = ruleFor('.ai-compose textarea::placeholder');
    expect(rule).toMatch(/color:\s*var\(--text-placeholder\)/);

    const placeholder = token('--text-placeholder');
    for (const surface of ['--bg-0', '--bg-1', '--bg-2', '--bg-3']) {
      const ratio = contrast(placeholder, token(surface));
      expect(ratio, `${placeholder} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the light theme readable with its own placeholder colour', () => {
    const rule = ruleFor('body.light .ai-compose textarea::placeholder');

    expect(rule).toMatch(/color:\s*hsl\(var\(--muted-foreground\)\)/);
  });
});
