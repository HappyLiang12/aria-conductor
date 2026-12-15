import { describe, expect, it } from 'vitest';
import { formatDuration } from '../workflowYaml';

describe('formatDuration', () => {
  it('carries a rounded 60 seconds into the next minute', () => {
    expect(formatDuration(599573)).toBe('10m 0s');
  });

  it('formats minutes and seconds without a dangling 60s', () => {
    expect(formatDuration(60000)).toBe('1m 0s');
    expect(formatDuration(90000)).toBe('1m 30s');
    expect(formatDuration(3599000)).toBe('59m 59s');
    expect(formatDuration(3599500)).toBe('60m 0s');
  });

  it('keeps sub-minute and missing durations readable', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(750)).toBe('750ms');
    expect(formatDuration(1500)).toBe('1.5s');
  });
});
