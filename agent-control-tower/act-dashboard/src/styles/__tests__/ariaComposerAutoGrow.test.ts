import { describe, expect, it } from 'vitest';
import { ruleFor } from './cssTestUtils';

/**
 * L2 from the live UI QA (2026-12): a long draft stayed ~53px with an internal
 * scrollbar. The shared composer input sizes itself to its content, capped by
 * the bounded max-height.
 */
describe('Aria composer auto-grow (L2)', () => {
  it('lets the shared composer input size itself while the max-height bounds it', () => {
    const rule = ruleFor('.ai-compose-input');

    expect(rule).toMatch(/field-sizing:\s*content/);
    expect(rule).toMatch(/max-height:/);
  });
});
