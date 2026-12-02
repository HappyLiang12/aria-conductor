/** One canonical runtime label: core/mode, or the core alone when mode is unknown. */
export function runtimeLabel(core?: string | null, mode?: string | null): string {
  if (!core) return 'runtime unknown';
  return mode ? `${core}/${mode}` : core;
}
