/** Require the exact acknowledged workflow revision, never an assumed success. */
export function confirmedVersion(value: unknown, id: string | undefined, expected: number): number {
  if (!value || typeof value !== 'object') throw new Error('Workflow write was not confirmed');
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id || (id !== undefined && row.id !== id)
      || typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version !== expected) {
    throw new Error('Workflow write was not confirmed');
  }
  return row.version;
}
