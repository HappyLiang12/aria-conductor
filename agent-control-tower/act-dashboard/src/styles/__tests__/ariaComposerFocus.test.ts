import { describe, expect, it } from 'vitest';
import { ruleFor, stylesheet } from './cssTestUtils';

/**
 * M5 from the live UI QA (2026-12): focusing the Aria composer left no visible
 * indicator (computed outline none, border unchanged). These tests pin the rule
 * text that makes the ring effective; dropping the declaration reddens here.
 */
describe('Aria composer focus ring (M5)', () => {
  it('draws a visible focus-visible ring on the shared composer input', () => {
    const rule = ruleFor('.ai-compose-input:focus-visible');

    expect(rule).toMatch(/outline:\s*2px solid var\(--brand-2\)/);
    expect(rule).toMatch(/outline-offset:\s*2px/);
    expect(rule).toMatch(/border-color:\s*var\(--brand-2\)/);
  });

  it('uses the theme ring token in light mode', () => {
    const rule = ruleFor('body.light .ai-compose-input:focus-visible');

    expect(rule).toMatch(/outline-color:\s*hsl\(var\(--ring\)\)/);
    expect(rule).toMatch(/border-color:\s*hsl\(var\(--ring\)\)/);
  });

  it('keeps the focus ring above the legacy :focus rule that removes the outline', () => {
    const legacy = stylesheet.indexOf('.ai-compose-input:focus{');
    const focusVisible = stylesheet.indexOf('.ai-compose-input:focus-visible');
    expect(legacy).toBeGreaterThan(-1);
    expect(focusVisible).toBeGreaterThan(legacy);
  });
});
