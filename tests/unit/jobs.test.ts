/**
 * Background jobs (§56, §81): a cancelled preview never delays the next one.
 * A stub Worker records what the manager sends and when it is stopped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobManager } from '../../src/app/jobs';

class StubWorker {
  static all: StubWorker[] = [];
  posted: number[] = [];
  terminated = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() {
    StubWorker.all.push(this);
  }
  postMessage(m: { jobId: number }) {
    this.posted.push(m.jobId);
  }
  terminate() {
    this.terminated = true;
  }
  /** the worker finishes a job */
  finish(jobId: number) {
    this.onmessage?.({ data: { jobId, ok: true, data: new Uint8ClampedArray(4), width: 1, height: 1 } });
  }
}

const buf = () => ({ width: 1, height: 1, channels: 4 as const, data: new Uint8ClampedArray(4) });

describe('job manager', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    StubWorker.all = [];
  });

  it('a newer job of the same key stops the worker busy with the older one; the new job runs on a fresh worker', async () => {
    vi.stubGlobal('Worker', StubWorker);
    const jobs = new JobManager();
    const a = jobs.run('dialog:r', buf(), { filter: 'gaussianBlur', params: { radius: 2 } });
    const b = jobs.run('dialog:r', buf(), { filter: 'gaussianBlur', params: { radius: 8 } });
    await expect(a.promise).rejects.toMatchObject({ cancelled: true });
    const [w1, w2] = StubWorker.all;
    expect(w1.terminated).toBe(true);
    expect(w1.posted).toEqual([a.id]);
    expect(w2.posted).toEqual([b.id]); // not queued behind the obsolete job
    w2.finish(b.id);
    await expect(b.promise).resolves.toMatchObject({ width: 1 });
    expect(jobs.isLatest('dialog:r', b.id)).toBe(true);
  });

  it('cancelling (a closed dialog) stops the worker; another key still waiting keeps it running', async () => {
    vi.stubGlobal('Worker', StubWorker);
    const jobs = new JobManager();
    const a = jobs.run('dialog:r', buf(), { filter: 'gaussianBlur', params: {} });
    const other = jobs.run('thumb:x', buf(), { filter: 'gaussianBlur', params: {} });
    a.cancel();
    await expect(a.promise).rejects.toMatchObject({ cancelled: true });
    expect(StubWorker.all[0].terminated).toBe(false); // the other job still needs it
    StubWorker.all[0].finish(other.id);
    await expect(other.promise).resolves.toBeTruthy();
    const c = jobs.run('dialog:r', buf(), { filter: 'gaussianBlur', params: {} });
    c.cancel();
    await expect(c.promise).rejects.toMatchObject({ cancelled: true });
    expect(StubWorker.all[0].terminated).toBe(true);
    // cancelling a finished job changes nothing
    const d = jobs.run('dialog:r', buf(), { filter: 'gaussianBlur', params: {} });
    StubWorker.all[1].finish(d.id);
    await d.promise;
    d.cancel();
    expect(StubWorker.all[1].terminated).toBe(false);
  });
});
