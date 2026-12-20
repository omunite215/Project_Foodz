/** Runs `work` for each item one after another (never at once) and collects the answers. */
export function inTurn<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  return items.reduce<Promise<R[]>>(
    async (answers, item) => [...(await answers), await work(item)],
    Promise.resolve([]),
  );
}
