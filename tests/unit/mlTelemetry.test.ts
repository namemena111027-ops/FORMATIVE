/** The MediaPipe usage logger is switched off: nothing is sent to a third party. */
import { describe, expect, it, vi } from 'vitest';
import { silenceTelemetry } from '../../src/features/mlSelect';

/** the shape of MediaPipe Tasks 1.2.3's logger (minified names: queue `i`, timer `h`, transport `o`) */
function fakeTask() {
  const send = vi.fn();
  const logger = {
    i: [] as unknown[],
    h: setInterval(() => logger.flush(), 60_000) as ReturnType<typeof setInterval> | undefined,
    o: { send },
    error: undefined as Error | undefined,
    flush() {
      if (this.error || !this.i.length) return;
      this.o.send({ url: 'https://example.invalid/v1/log' });
      this.i = [];
    },
    close() {
      if (this.h !== undefined) clearInterval(this.h);
      this.h = undefined;
      this.flush();
    },
  };
  logger.i.push('record');
  return { task: { h: { graph: {} }, o: { v: 0, m: logger } }, logger, send };
}

describe('silenceTelemetry', () => {
  it('finds the logger by shape, stops its timer and sends nothing', () => {
    const { task, logger, send } = fakeTask();
    expect(silenceTelemetry(task)).toBe(1);
    expect(logger.h).toBeUndefined();
    logger.i.push('later record');
    logger.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves objects without a logger alone', () => {
    expect(silenceTelemetry({ a: { b: { close() {} } } })).toBe(0);
  });
});
