// Lists of saved things are joined the same way everywhere: put the better one first, then keep the first of each id.

/** Best first, and only the first of each id. Where `better` sees no difference, the order given decides. */
export function firstOfEach<T extends { id: string }>(items: readonly T[], better: (a: T, b: T) => number): T[] {
  const seen = new Set<string>();
  return [...items].sort(better).filter(({ id }) => !seen.has(id) && !!seen.add(id));
}

export const newer = (a: { createdAt: number }, b: { createdAt: number }): number => b.createdAt - a.createdAt;
