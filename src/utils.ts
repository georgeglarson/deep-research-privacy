export class RateLimiter {
  private lastRequestTime: number = 0;
  private queue: Promise<void> = Promise.resolve();
  private minInterval: number;

  constructor(minInterval: number = 1000) {
    this.minInterval = minInterval;
  }

  waitForNextSlot(): Promise<void> {
    // Callers are served one at a time, and each one is spaced from the
    // previous caller's actual start time. This keeps concurrent requests one
    // interval apart even if a timer fires late (e.g. a blocked event loop).
    const slot = this.queue.then(async () => {
      const waitTime = this.lastRequestTime + this.minInterval - Date.now();
      if (waitTime > 0) {
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
      this.lastRequestTime = Date.now();
    });
    this.queue = slot;
    return slot;
  }
}

export function cleanQuery(query: string): string {
  return query.replace(/\?+$/, '').trim();
}

export function slugify(text: string, maxLength = 50): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, maxLength);
}

export async function ensureDir(fs: any, dirPath: string): Promise<void> {
  try {
    await fs.access(dirPath);
  } catch {
    await fs.mkdir(dirPath, { recursive: true });
  }
}

export async function batchPromises<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number,
): Promise<T[]> {
  const results: T[] = [];
  const executing: Promise<void>[] = [];

  for (const task of tasks) {
    const promise = task().then(result => {
      results.push(result);
      executing.splice(executing.indexOf(promise), 1);
    });

    executing.push(promise);

    if (executing.length >= concurrency) {
      await Promise.race(executing);
    }
  }

  await Promise.all(executing);
  return results;
}
