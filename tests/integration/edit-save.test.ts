import { expect, it, vi } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { createDocument } from '../../src/core/document/factory';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { readPackage } from '../../src/core/serialization/format';
import { Persistence } from '../../src/storage/persistence';
import { penTool, editableGeometry } from '../../src/tools/pathTools';

function setup() {
  const engine = new EditorEngine();
  const session = engine.openDocument(createDocument({ width: 100, height: 100 }), new RenderResources(monoMeasurer));
  return { engine, session };
}

it('does not acknowledge volatile memory as a saved project and offers a native backup', async () => {
  const { engine, session } = setup();
  const storage = new Persistence(engine);
  session.execute('rename', d => ({ ...d, name: 'Edited' }));
  expect(await storage.save(session)).toBe(false);
  expect(session.dirty).toBe(true);
  expect(engine.state.toasts.at(-1)?.action?.label).toBe('action.downloadBackup');
});

it('saves the revision requested to a file handle while later edits stay dirty', async () => {
  const { engine, session } = setup();
  const storage = new Persistence(engine);
  const write = vi.fn(async (_bytes: Uint8Array) => {});
  session.fileHandle = { createWritable: async () => ({ write, close: async () => {} }) } as unknown as FileSystemFileHandle;
  session.execute('rename', d => ({ ...d, name: 'Requested' }));
  const revision = session.doc.rev;
  const saving = storage.save(session);
  session.execute('rename', d => ({ ...d, name: 'Later' }));
  expect(await saving).toBe(true);
  const loaded = await readPackage(write.mock.calls[0][0]);
  expect([loaded.doc.name, loaded.doc.rev]).toEqual(['Requested', revision]);
  expect(session.dirty).toBe(true);
  engine.onSessionClose?.(session);
});

it('cancelling a pen drag keeps the preceding anchors and history intact', () => {
  const ctx = setup();
  const s = ctx.session;
  const point = (x: number, y: number) => ({
    world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons: 1,
    shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0,
  });
  for (const p of [point(10, 10), point(60, 30)]) {
    penTool.down!(ctx, p);
    penTool.up!(ctx, p);
  }
  const before = s.doc;
  const count = s.history.entries().past.length;
  const id = s.selection[0];
  expect(editableGeometry(before.nodes[id])?.subpaths[0].points).toHaveLength(2);
  penTool.down!(ctx, point(75, 80));
  penTool.move!(ctx, point(80, 86));
  expect(penTool.key!(ctx, { key: 'Escape' } as KeyboardEvent)).toBe(true);
  expect(s.inTransaction).toBe(false);
  expect(s.doc).toBe(before);
  expect(s.history.entries().past).toHaveLength(count);
});
