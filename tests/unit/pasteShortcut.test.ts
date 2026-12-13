// @vitest-environment happy-dom
/**
 * Ctrl/⌘+V and the system clipboard: the shortcut used to cancel the key, so
 * the browser's paste event (the only way to read a screenshot or an image
 * copied in another app without a permission prompt) never came.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { installShortcuts, takePendingPaste } from '../../src/app/shortcuts';
import { copySelection } from '../../src/app/ops/clipboard';

let uninstall: (() => void) | null = null;
afterEach(() => uninstall?.());

const ctrlV = (shift = false) => {
  const ev = new KeyboardEvent('keydown', { key: shift ? 'V' : 'v', code: 'KeyV', ctrlKey: true, shiftKey: shift, bubbles: true, cancelable: true });
  window.dispatchEvent(ev);
  return ev;
};

describe('Ctrl/⌘+V and the system clipboard', () => {
  it('nothing copied here: the key is left to the browser, so its paste event brings the system clipboard', () => {
    const e = new EditorEngine();
    uninstall = installShortcuts(e);
    expect(ctrlV().defaultPrevented).toBe(false);
    expect(takePendingPaste()).toEqual({ inPlace: false });
    expect(ctrlV(true).defaultPrevented).toBe(false);
    expect(takePendingPaste()).toEqual({ inPlace: true }); // Ctrl+Shift+V = Paste in Place
  });

  it('after a copy here the internal paste runs at once; after switching apps the system clipboard gets a say, with our copy as the fallback', async () => {
    const e = new EditorEngine();
    let d = createDocument({ width: 200, height: 200 });
    const r = createShape({ kind: 'rect', x: 10, y: 10, width: 20, height: 20, radius: 0 }, { fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });
    d = insertNode(d, r);
    const s = e.openDocument(d, new RenderResources(monoMeasurer));
    uninstall = installShortcuts(e);
    e.select([r.id]);
    await copySelection(e);
    const paths = () => Object.values(s.doc.nodes).filter((n) => n.type === 'path').length;
    expect(ctrlV().defaultPrevented).toBe(true);
    expect(paths()).toBe(2);
    window.dispatchEvent(new Event('blur')); // e.g. the user took a screenshot
    expect(ctrlV().defaultPrevented).toBe(false);
    expect(paths()).toBe(2); // waiting for the browser's paste event…
    await new Promise((res) => setTimeout(res, 250));
    expect(paths()).toBe(3); // …none came: our copy is pasted
  });
});
