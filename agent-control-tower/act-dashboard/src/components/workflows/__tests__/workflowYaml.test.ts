import { describe, expect, it } from 'vitest';
import { formatDuration } from '../workflowYaml';

describe('formatDuration', () => {
  it('carries a rounded 60 seconds into the next minute', () => {
    expect(formatDuration(599573)).toBe('10m 0s');
  });

  it('formats minutes and seconds without a dangling 60s', () => {
    expect(formatDuration(60000)).toBe('1m 0s');
    // 59.95s rounds to a full minute instead of rendering "60.0s".
    expect(formatDuration(59950)).toBe('1m 0s');
    expect(formatDuration(59000)).toBe('59.0s');
    expect(formatDuration(90000)).toBe('1m 30s');
    expect(formatDuration(3599000)).toBe('59m 59s');
    // A rounded 60 minutes carries into the hours tier (WF-F3).
    expect(formatDuration(3599500)).toBe('1h 0m 0s');
  });

  it('formats hours and days instead of raw minutes (WF-F3)', () => {
    expect(formatDuration(3600000)).toBe('1h 0m 0s');
    expect(formatDuration(3723000)).toBe('1h 2m 3s');
    expect(formatDuration(185818000)).toBe('2d 3h 36m');
    expect(formatDuration(86400000)).toBe('1d 0h 0m');
    // Just under a day still reads as hours.
    expect(formatDuration(86399000)).toBe('23h 59m 59s');
  });

  it('keeps sub-minute and missing durations readable', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(750)).toBe('750ms');
    expect(formatDuration(1500)).toBe('1.5s');
  });
});
