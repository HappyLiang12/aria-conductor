import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `.ask-ctx` is the supporting-context line under decision cards. jsdom does not
 * lay out author stylesheets, so what this test can do is pin the rule TEXT that
 * makes its authored spacing effective: `display: block` is the property that
 * turns the authored 6px bottom margin into spacing, and dropping it reddens
 * here.
 *
 * The path is relative to the package root, which is the cwd of `pnpm test` and of the
 * documented gate command (`pnpm exec vitest run ...` from `act-dashboard`).
 */
const stylesheet = readFileSync('src/styles/index.css', 'utf8');

function ruleFor(selector: string): string {
  const match = stylesheet.match(new RegExp(`(^|\\n)${selector} \\{([^}]*)\\}`));
  if (!match) throw new Error(`no '${selector}' rule in index.css`);
  return match[2]!;
}

describe('.ask-ctx', () => {
  it('is block-level with the authored bottom margin', () => {
    const rule = ruleFor('.ask-ctx');

    expect(rule).toContain('display: block');
    expect(rule).toContain('margin-bottom: 6px');
  });
});
