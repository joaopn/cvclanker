const hidden = new Set<string>();
const listeners = new Set<(batchId: string) => void>();

function notify(batchId: string) {
  for (const listener of listeners) {
    try {
      listener(batchId);
    } catch {
      // A broken subscriber must not stop the others being told.
    }
  }
}

export function hideJobActionProgress(batchId: string): void {
  if (hidden.has(batchId)) return;
  hidden.add(batchId);
  notify(batchId);
}

export function showJobActionProgress(batchId: string): void {
  if (!hidden.delete(batchId)) return;
  notify(batchId);
}

export function isJobActionProgressHidden(batchId: string): boolean {
  return hidden.has(batchId);
}

export function subscribeToJobActionProgressVisibility(
  listener: (batchId: string) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function forgetJobActionProgress(batchId: string): void {
  hidden.delete(batchId);
}

export function resetJobActionProgressVisibilityForTests(): void {
  hidden.clear();
  listeners.clear();
}
