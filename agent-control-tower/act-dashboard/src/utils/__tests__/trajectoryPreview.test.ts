import { describe, expect, it } from 'vitest';
import { stripCliStartupBanner } from '../trajectoryPreview';

const QODER_BANNER = [
  '   ██████                                      ╭─ Tips for getting started ───────────────────────────────────╮',
  ' ██      ██                                    │ 1. Use AGENTS.md files to customize interactions             │',
  ' ██  ██  ██  Qoder CLI v1.2.2                  │ 2. /help for more information                                │',
  ' ██    ██                                      │ 3. Ask coding questions, edit code or run commands           │',
  '   ████  ██  Signed in Personal Access Token   │ 4. Be specific for the best results                          │',
  '                                              ╰──────────────────────────────────────────────────────────────╯',
].join('\n');

describe('stripCliStartupBanner', () => {
  it('returns ordinary content unchanged', () => {
    const content = 'Plain assistant reply\nwith two lines';
    expect(stripCliStartupBanner(content)).toBe(content);
  });

  it('skips the Qoder startup banner and starts at the first reply marker', () => {
    const content = [
      QODER_BANNER,
      '> Output exactly PROBE-SCREEN-OK-1234 and nothing else. Do not run any tools.',
      'Thinking',
      '│ The user wants a literal token.',
      '▪ PROBE-SCREEN-OK-1234',
      '   ? for shortcuts',
    ].join('\n');

    const stripped = stripCliStartupBanner(content);
    expect(stripped.startsWith('▪ PROBE-SCREEN-OK-1234')).toBe(true);
    expect(stripped).not.toContain('Tips for getting started');
  });

  it('trims leading blank lines between the banner and the reply', () => {
    const content = `${QODER_BANNER}\n\n\n▪ Actual reply`;
    expect(stripCliStartupBanner(content)).toBe('▪ Actual reply');
  });

  it('falls back to the first non-banner line when no reply marker exists', () => {
    const content = `${QODER_BANNER}\n\nActual reply\nsecond line`;
    expect(stripCliStartupBanner(content)).toBe('Actual reply\nsecond line');
  });

  it('falls back to the original trimmed content when nothing follows the banner', () => {
    const content = `${QODER_BANNER}\n\n`;
    expect(stripCliStartupBanner(content)).toBe(content.trim());
  });

  it('handles a bare marker without box art', () => {
    const content = 'Tips for getting started\n\nFinal answer';
    expect(stripCliStartupBanner(content)).toBe('Final answer');
  });
});
