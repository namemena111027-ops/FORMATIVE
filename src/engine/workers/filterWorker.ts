/// <reference lib="webworker" />
import { filterById, runAdjustment } from '../../features/filterRegistry';
import type { Adjustment } from '../../core/document/types';

/** Background filter execution (§56): one job at a time per worker; results carry the job id. */
interface Job {
  jobId: number;
  kind: 'filter' | 'adjustment';
  filter?: string;
  params?: Record<string, number | boolean | string>;
  adjustment?: Adjustment;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

self.onmessage = (ev: MessageEvent<Job>) => {
  const job = ev.data;
  try {
    const buf = { width: job.width, height: job.height, channels: 4 as const, data: job.data };
    let out;
    if (job.kind === 'adjustment' && job.adjustment) out = runAdjustment(buf, job.adjustment);
    else {
      const f = filterById(job.filter ?? '');
      if (!f) throw new Error(`Unknown filter ${job.filter}`);
      out = f.run(buf, job.params ?? {});
    }
    (self as unknown as Worker).postMessage({ jobId: job.jobId, ok: true, data: out.data, width: out.width, height: out.height }, [out.data.buffer]);
  } catch (e) {
    (self as unknown as Worker).postMessage({ jobId: job.jobId, ok: false, error: (e as Error).message });
  }
};
