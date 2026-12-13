/**
 * Uniform, abortable concurrent batch runner for Papyr queues
 * (raw downloads, unified AI validation, and article analysis).
 */

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface AbortableBatchOptions<T> {
  items: readonly T[];
  concurrency: number;
  signal: AbortSignal;
  staggerMs?: number;
  delayBetweenMs?: number;
  onProgress?: (state: { done: number; total: number; activeCount: number; currentItem?: T }) => void;
  worker: (item: T, signal: AbortSignal) => Promise<void>;
}

/**
 * Runs `worker` over `items` with bounded concurrency and instant cancellation via `signal`.
 * Stops pulling new items immediately when `signal.aborted` becomes true.
 */
export async function runAbortableBatch<T>(opts: AbortableBatchOptions<T>): Promise<{
  completed: number;
  aborted: boolean;
}> {
  const {
    items,
    concurrency,
    signal,
    staggerMs = 250,
    delayBetweenMs = 250,
    onProgress,
    worker,
  } = opts;

  if (items.length === 0 || signal.aborted) {
    return { completed: 0, aborted: signal.aborted };
  }

  let nextIndex = 0;
  let doneCount = 0;
  let activeCount = 0;
  let latestItem: T | undefined;

  const emitProgress = () => {
    onProgress?.({
      done: doneCount,
      total: items.length,
      activeCount,
      currentItem: latestItem,
    });
  };

  emitProgress();

  const workerCount = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
    (async () => {
      if (workerIdx > 0 && staggerMs > 0) {
        await sleepAbortable(workerIdx * staggerMs, signal);
      }

      while (!signal.aborted) {
        const currentIdx = nextIndex;
        if (currentIdx >= items.length) break;
        nextIndex += 1;

        const item = items[currentIdx];
        activeCount += 1;
        latestItem = item;
        emitProgress();

        try {
          await worker(item, signal);
        } finally {
          activeCount = Math.max(0, activeCount - 1);
          doneCount += 1;
          emitProgress();
        }

        if (!signal.aborted && nextIndex < items.length && delayBetweenMs > 0) {
          await sleepAbortable(delayBetweenMs, signal);
        }
      }
    })()
  );

  await Promise.all(workers);
  return { completed: doneCount, aborted: signal.aborted };
}
