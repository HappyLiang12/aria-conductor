import { describe, expect, it } from 'vitest';
import { ruleFor } from './cssTestUtils';

/**
 * UAT low: the Inspect/Edit YAML textarea grew to 1744px on a long document
 * because the shared `field-sizing-content` utility let it size to its content.
 * The authored rule must pin a fixed, scrollable height that wins over the
 * utility.
 */
describe('Workflow YAML editor bounded height', () => {
  it('overrides field-sizing-content with a fixed scrollable height', () => {
    const rule = ruleFor('.workflow-editor-textarea');

    expect(rule).toMatch(/field-sizing:\s*fixed\s*!important/);
    expect(rule).toMatch(/height:\s*16rem/);
    expect(rule).toMatch(/max-height:\s*20rem/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });
});
