export class RateLimiter {
  private nextSlotTime: number = 0;
  private minInterval: number;

  constructor(minInterval: number = 1000) {
    this.minInterval = minInterval;
  }

  async waitForNextSlot(): Promise<void> {
    // Reserve the slot before waiting so that concurrent callers queue up
    // one interval apart instead of all waking up at the same time.
    const now = Date.now();
    const slot = Math.max(now, this.nextSlotTime);
    this.nextSlotTime = slot + this.minInterval;

    const waitTime = slot - now;
    if (waitTime > 0) {
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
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
