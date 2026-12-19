// Keep a coherent group of statuses so a stale draft cannot coexist with its sent copy.
export async function snapshot<T>(read: () => Promise<T>, previous: T, last?: number) {
  try {
    return { value: await read(), last: Date.now(), stale: false };
  } catch {
    return { value: previous, last, stale: true };
  }
}

export async function decideBatch<T>(items: T[], decide: (item: T) => Promise<boolean>) {
  const failed: T[] = [];
  const unknown: T[] = [];
  for (const item of items) {
    try {
      if (!await decide(item)) failed.push(item);
    } catch {
      unknown.push(item);
    }
  }
  return { failed, unknown, completed: items.length - failed.length - unknown.length };
}
