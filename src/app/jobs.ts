import type { Adjustment } from '../core/document/types';
import type { PixelBuffer } from '../engine/raster/surface';
import { filterById, runAdjustment } from '../features/filterRegistry';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface JobHandle {
  id: number;
  status: JobStatus;
  promise: Promise<PixelBuffer>;
  cancel(): void;
}

/**
 * Background job manager (§56, §81). Each job has an id; cancelling a job or
 * starting a newer one for the same key makes stale results resolve as
 * 'cancelled' so they can never overwrite newer state. Falls back to the main
 * thread when Workers are unavailable.
 */
export class JobManager {
  private seq = 0;
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (b: PixelBuffer) => void; reject: (e: Error) => void; handle: JobHandle }>();
  private latestByKey = new Map<string, number>();

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return null;
    try {
      this.worker = new Worker(new URL('../engine/workers/filterWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => {
        const { jobId, ok, data, width, height, error } = ev.data;
        const p = this.pending.get(jobId);
        if (!p) return;
        this.pending.delete(jobId);
        if (p.handle.status === 'cancelled') return;
        if (ok) {
          p.handle.status = 'completed';
          p.resolve({ width, height, channels: 4, data });
        } else {
          p.handle.status = 'failed';
          p.reject(new Error(error));
        }
      };
      this.worker.onerror = (e) => {
        // a crashed worker never takes the document with it (§67)
        for (const [, p] of this.pending) {
          p.handle.status = 'failed';
          p.reject(new Error(e.message || 'Worker failed'));
        }
        this.pending.clear();
        this.worker?.terminate();
        this.worker = null;
      };
    } catch {
      this.worker = null;
    }
    return this.worker;
  }

  run(key: string, buf: PixelBuffer, job: { filter?: string; params?: Record<string, number | boolean | string>; adjustment?: Adjustment }): JobHandle {
    const id = ++this.seq;
    const prev = this.latestByKey.get(key);
    if (prev) this.cancelJob(prev);
    this.latestByKey.set(key, id);
    let resolve!: (b: PixelBuffer) => void, reject!: (e: Error) => void;
    const promise = new Promise<PixelBuffer>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const handle: JobHandle = { id, status: 'queued', promise, cancel: () => this.cancelJob(id) };
    const w = this.ensureWorker();
    if (w) {
      this.pending.set(id, { resolve, reject, handle });
      handle.status = 'running';
      const copy = buf.data.slice();
      w.postMessage({ jobId: id, kind: job.adjustment ? 'adjustment' : 'filter', filter: job.filter, params: job.params, adjustment: job.adjustment, width: buf.width, height: buf.height, data: copy }, [copy.buffer]);
    } else {
      handle.status = 'running';
      setTimeout(() => {
        if (handle.status === 'cancelled') return;
        try {
          const out = job.adjustment ? runAdjustment(buf, job.adjustment) : filterById(job.filter!)!.run(buf, job.params ?? {});
          handle.status = 'completed';
          resolve(out);
        } catch (e) {
          handle.status = 'failed';
          reject(e as Error);
        }
      }, 0);
    }
    return handle;
  }

  private cancelJob(id: number): void {
    const p = this.pending.get(id);
    if (p) {
      p.handle.status = 'cancelled';
      this.pending.delete(id);
      p.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      // A worker cannot stop a computation half way: with nothing else waiting for it, it is
      // stopped and a fresh one starts with the next job, so a new preview never queues behind
      // previews nobody will see (a closed dialog, every step of a slider drag).
      if (!this.pending.size && this.worker) {
        this.worker.terminate();
        this.worker = null;
      }
    }
  }

  isLatest(key: string, id: number): boolean {
    return this.latestByKey.get(key) === id;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const jobs = new JobManager();
