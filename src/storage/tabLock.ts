/**
 * Multi-tab protection (§52.5): a Web Lock per project. A second tab that
 * opens the same project gets it read-only instead of silently overwriting.
 */
const held = new Map<string, () => void>();

export async function acquireProjectLock(id: string): Promise<boolean> {
  if (held.has(id)) return true;
  const locks = (typeof navigator !== 'undefined' ? navigator.locks : undefined) as LockManager | undefined;
  if (!locks?.request) return true; // no Web Locks: best effort (BroadcastChannel notice below)
  return new Promise<boolean>((resolve) => {
    locks
      .request(`formative-project-${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>((release) => held.set(id, release));
      })
      .catch(() => resolve(true));
  });
}

export function releaseProjectLock(id: string): void {
  held.get(id)?.();
  held.delete(id);
}

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('formative') : null;

export function broadcast(msg: { type: 'saved' | 'deleted'; id: string }): void {
  channel?.postMessage(msg);
}

export function onBroadcast(fn: (msg: { type: string; id: string }) => void): () => void {
  if (!channel) return () => {};
  const h = (e: MessageEvent) => fn(e.data);
  channel.addEventListener('message', h);
  return () => channel.removeEventListener('message', h);
}
