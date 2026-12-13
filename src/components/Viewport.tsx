import { useCallback, useEffect, useRef } from 'react';
import { useEditor, useEngine, useTr } from './context';
import type { ToolPointer } from '../tools/types';
import { renderOutline, renderScene } from '../engine/render/renderer';
import { pixelPreviewRegion, renderPixelPreview } from '../engine/render/pixelPreview';
import { compose, scaling, multiply, apply } from '../core/geometry/matrix';
import { snapState } from '../tools/snap';
import { drawSelectionFrame, selectHoverGuide } from '../tools/select';
import { drawTextEditOverlay } from '../tools/typeTools';
import { importFiles } from '../app/ops/io';
import { applyTextInput, endTextEdit, setComposition, setTextSelection, verticalCaret } from '../app/ops/text';
import { plainText, caretAt } from '../engine/text/layout';
import { cachedLayout } from '../engine/render/bounds';
import { quickMaskCanvas } from '../engine/render/resources';
import { worldMatrix } from '../core/document/tree';
import type { TextNode } from '../core/document/types';
import { isMac, textEditCommand } from '../app/shortcuts';
import { runCommand } from '../app/commands';
import { drawGuides } from '../tools/guides';
import { addGuide, moveGuide } from '../app/ops/document';
import { CanvasScrollbar } from './Chrome';
import { pasteFromSystem, copySelection, writeSystemClipboard } from '../app/ops/clipboard';
import { takePendingPaste } from '../app/shortcuts';
import { previewMap, QUICK_MASK_PREVIEW } from '../app/preview';
import { ISOLATION_DIM } from '../app/ops/isolation';
import { IsolationBar } from './IsolationBar';

const CHECKER = 8;

function checkerPattern(ctx: CanvasRenderingContext2D, dark: boolean): CanvasPattern | null {
  const c = document.createElement('canvas');
  c.width = c.height = CHECKER * 2;
  const g = c.getContext('2d')!;
  g.fillStyle = dark ? '#5a5a5a' : '#ffffff';
  g.fillRect(0, 0, CHECKER * 2, CHECKER * 2);
  g.fillStyle = dark ? '#444' : '#d9d9d9';
  g.fillRect(0, 0, CHECKER, CHECKER);
  g.fillRect(CHECKER, CHECKER, CHECKER, CHECKER);
  return ctx.createPattern(c, 'repeat');
}

/** Hidden textarea driving in-place text editing; IME composition stays native (§44.1). */
/** How far the vertical canvas scroll bar reaches over the canvas's right edge (it lies on the canvas in the design layout). */
function rightCover(el: HTMLElement): number {
  const bar = el.closest('.viewport-shell')?.querySelector('.canvas-scroll.y');
  if (!bar) return 0;
  const a = el.getBoundingClientRect();
  const b = bar.getBoundingClientRect();
  if (!b.width || b.left >= a.right || b.right <= a.left || b.bottom <= a.top || b.top >= a.bottom) return 0;
  return Math.max(0, a.right - b.left);
}

function TextInput() {
  const engine = useEngine();
  const ref = useRef<HTMLTextAreaElement>(null);
  const nodeId = useEditor((s) => s.activeTextNode);
  useEditor((s) => s.rev);
  const s = engine.active();
  const node = nodeId && s ? (s.doc.nodes[nodeId] as TextNode | undefined) : undefined;
  const plain = node ? plainText(node.runs) : '';
  const composing = useRef(false);
  const lastPlain = useRef(plain);
  /** the selection the textarea and the document last agreed on */
  const agreed = useRef<{ start: number; end: number } | null>(null);
  // keep textarea in sync with the document (undo/redo, style changes)
  useEffect(() => {
    const ta = ref.current;
    if (!ta || !node || composing.current) return;
    const te = s?.textEdit;
    const valueChanged = ta.value !== plain;
    if (valueChanged) ta.value = plain;
    // the caret or selection moved without the textarea (a click in the text,
    // the Glyphs panel, undo): arrow keys must continue from there. A change
    // the textarea made itself and has not reported yet is left alone.
    if (te && (valueChanged || te.start !== agreed.current?.start || te.end !== agreed.current?.end)) {
      ta.setSelectionRange(Math.min(te.start, te.end), Math.max(te.start, te.end), te.start > te.end ? 'backward' : 'forward');
      agreed.current = { start: te.start, end: te.end };
    }
    lastPlain.current = plain;
  });
  // while typing, a click on a panel's button or check box (Subscript, an
  // OpenType feature, a glyph) acts without taking the keyboard from the
  // text: the next key goes to the text at once, not after a focus round trip
  useEffect(() => {
    if (!nodeId) return;
    const keep = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (e.button !== 0 || !t?.closest('.panel-body') || document.activeElement !== ref.current) return;
      if (t.closest('button, label.check, input[type="checkbox"], input[type="radio"]')) e.preventDefault();
    };
    document.addEventListener('mousedown', keep, true);
    return () => document.removeEventListener('mousedown', keep, true);
  }, [nodeId]);
  useEffect(() => {
    const ta = ref.current;
    if (!ta || !nodeId) return;
    ta.value = plain;
    const te = engine.active()?.textEdit;
    ta.focus({ preventScroll: true });
    if (te) ta.setSelectionRange(Math.min(te.start, te.end), Math.max(te.start, te.end));
  }, [nodeId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!node || !s) return null;
  const apply_ = () => {
    const ta = ref.current!;
    const old = lastPlain.current;
    const nv = ta.value;
    if (nv === old) return;
    let a = 0;
    while (a < old.length && a < nv.length && old[a] === nv[a]) a++;
    let b = 0;
    while (b < old.length - a && b < nv.length - a && old[old.length - 1 - b] === nv[nv.length - 1 - b]) b++;
    lastPlain.current = nv;
    agreed.current = { start: ta.selectionEnd, end: ta.selectionEnd }; // the caret applyTextInput leaves
    applyTextInput(engine, a, old.length - b, nv.slice(a, nv.length - b), ta.selectionEnd);
  };
  const sync = () => {
    const ta = ref.current;
    if (!ta || composing.current) return;
    // start is the anchor, end the caret: a selection made leftwards keeps its caret on the left
    const [start, end] = ta.selectionDirection === 'backward' ? [ta.selectionEnd, ta.selectionStart] : [ta.selectionStart, ta.selectionEnd];
    agreed.current = { start, end };
    setTextSelection(engine, start, end);
  };
  // place the textarea at the caret so the IME candidate window appears there
  const layout = cachedLayout(node, s.res.measurer);
  const c = caretAt(layout, s.textEdit?.end ?? 0);
  const p = apply(multiply(s.viewMatrix(), worldMatrix(s.doc, node.id)), { x: c.x, y: c.bottom });
  return (
    <textarea
      ref={ref}
      className="text-input"
      aria-label="text"
      data-testid="text-input"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      style={{ left: p.x, top: p.y }}
      onCompositionStart={() => (composing.current = true)}
      onCompositionUpdate={(e) => setComposition(engine, e.data)}
      onCompositionEnd={() => {
        composing.current = false;
        setComposition(engine, '');
        apply_();
      }}
      onInput={() => {
        if (!composing.current) apply_();
      }}
      onSelect={sync}
      onKeyUp={sync}
      onMouseUp={sync}
      onBlur={() => {
        // keep focus while editing unless the user clicked UI elsewhere
        setTimeout(() => {
          if (engine.state.activeTextNode && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'SELECT' && document.activeElement !== ref.current) ref.current?.focus({ preventScroll: true });
        }, 0);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        // type adjustment keys (size, tracking / kerning, leading, baseline shift, caps, superscript) act on the text being edited
        const typeCmd = textEditCommand(engine, e.nativeEvent);
        if (typeCmd) {
          e.preventDefault();
          e.stopPropagation();
          runCommand(engine, typeCmd);
          return;
        }
        const mod = isMac() ? e.metaKey : e.ctrlKey;
        if (e.key === 'Escape') {
          e.preventDefault();
          endTextEdit(engine);
          engine.setTool('select');
          return;
        }
        if (mod && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) engine.active()?.redo();
          else engine.active()?.undo();
          return;
        }
        if (mod && e.key === 'Enter') {
          e.preventDefault();
          endTextEdit(engine);
          engine.setTool('select');
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const ta = ref.current!;
          const back = ta.selectionDirection === 'backward';
          const caret = back ? ta.selectionStart : ta.selectionEnd, anchor = back ? ta.selectionEnd : ta.selectionStart;
          const off = verticalCaret(engine, e.key === 'ArrowUp' ? -1 : 1, caret);
          if (e.shiftKey) ta.setSelectionRange(Math.min(anchor, off), Math.max(anchor, off), off < anchor ? 'backward' : 'forward');
          else ta.setSelectionRange(off, off);
          sync();
        }
        e.stopPropagation();
      }}
    />
  );
}

export function Viewport() {
  const engine = useEngine();
  const t = useTr();
  const wrap = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const rulerX = useRef<HTMLCanvasElement>(null);
  const rulerY = useRef<HTMLCanvasElement>(null);
  const activeId = useEditor((s) => s.activeId);
  const theme = useEditor((s) => s.theme);
  const rulers = useEditor((s) => s.view.rulers);
  const dirty = useRef({ main: true, overlay: true });
  const lastVersion = useRef('');
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; cx: number; cy: number; zoom: number; panX: number; panY: number } | null>(null);
  const panDrag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const guideDrag = useRef<{ axis: 'x' | 'y'; id?: string; pos: number } | null>(null);

  const requestRender = useCallback(() => {
    dirty.current.main = true;
    dirty.current.overlay = true;
  }, []);

  useEffect(() => {
    engine.ui.requestRender = requestRender;
    requestRender();
  }, [engine, requestRender]);

  // size tracking
  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      engine.ui.viewportSize = { width: r.width, height: r.height, coverRight: rightCover(el) };
      const dpr = window.devicePixelRatio || 1;
      for (const c of [main.current!, over.current!]) {
        c.width = Math.max(1, Math.round(r.width * dpr));
        c.height = Math.max(1, Math.round(r.height * dpr));
        c.style.width = `${r.width}px`;
        c.style.height = `${r.height}px`;
      }
      requestRender();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [engine, requestRender]);

  useEffect(() => {
    // new document → fit using the real, current viewport size (layout may have just changed)
    if (!activeId) return;
    const raf = requestAnimationFrame(() => {
      const r = wrap.current?.getBoundingClientRect();
      if (r && r.width > 0) engine.ui.viewportSize = { width: r.width, height: r.height, coverRight: rightCover(wrap.current!) };
      engine.fitToScreen();
    });
    return () => cancelAnimationFrame(raf);
  }, [activeId, engine]);

  // render loop
  useEffect(() => {
    let raf = 0;
    let lastOverlay = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const s = engine.active();
      const c = main.current, o = over.current;
      if (!c || !o) return;
      const dpr = window.devicePixelRatio || 1;
      const v = s ? `${s.id}:${s.version}:${s.viewport.zoom}:${s.viewport.panX}:${s.viewport.panY}:${s.viewport.rotation}:${c.width}:${c.height}:${theme}` : 'none';
      if (v !== lastVersion.current) {
        lastVersion.current = v;
        dirty.current.main = true;
        dirty.current.overlay = true;
      }
      const animated = !!s && (!!s.rasterSelection || !!s.textEdit);
      if (dirty.current.main) {
        dirty.current.main = false;
        const g = c.getContext('2d')!;
        g.setTransform(1, 0, 0, 1, 0, 0);
        const css = getComputedStyle(c);
        g.fillStyle = css.getPropertyValue('--pasteboard') || '#2a2a2a';
        g.fillRect(0, 0, c.width, c.height);
        if (s) {
          const view = compose(scaling(dpr), s.viewMatrix());
          // the resolved theme (the 'system' setting resolves to light or dark on <html data-theme>)
          const pat = checkerPattern(g, document.documentElement.dataset.theme !== 'light');
          const tgrid = !!engine.state.view.transparencyGrid;
          for (const ab of s.doc.artboards) {
            g.save();
            g.setTransform(view[0], view[1], view[2], view[3], view[4], view[5]);
            // the owner's design: a 2 px dark line centred on the artboard edge (1 px outside, 1 px inside,
            // under the artwork), whatever the zoom
            const fw = 1 / s.viewport.zoom;
            const inset = Math.min(fw, ab.width / 4, ab.height / 4);
            g.fillStyle = '#1c1c1c';
            g.fillRect(ab.x - fw, ab.y - fw, ab.width + fw * 2, ab.height + fw * 2);
            // View ▸ Show Transparency Grid: every artboard shows the checkerboard instead of its colour
            if (pat && (tgrid || !ab.background || ab.background.a < 1)) {
              g.setTransform(1, 0, 0, 1, 0, 0);
              const p0 = apply(view, { x: ab.x + inset, y: ab.y + inset });
              const p1 = apply(view, { x: ab.x + ab.width - inset, y: ab.y + ab.height - inset });
              g.fillStyle = pat;
              g.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
            } else {
              g.fillStyle = '#fff';
              g.fillRect(ab.x + inset, ab.y + inset, ab.width - inset * 2, ab.height - inset * 2);
            }
            g.restore();
          }
          try {
            const dim = s.isolated && s.doc.nodes[s.isolated] ? { keep: s.isolated, alpha: ISOLATION_DIM } : undefined;
            const ab = s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
            // Pixel Preview: the 1× pixels of a PNG export on the active artboard's grid, enlarged without smoothing
            const px = !s.outlineView && s.pixelPreview ? pixelPreviewRegion(view, c.width, c.height, ab?.x ?? 0, ab?.y ?? 0) : null;
            if (px) {
              const img = renderPixelPreview(s.doc, s.res, px, `${s.id}:${s.version}`, { rasterOverride: previewMap, dim });
              g.save();
              g.setTransform(view[0], view[1], view[2], view[3], view[4], view[5]);
              g.imageSmoothingEnabled = s.viewport.zoom * dpr < 1;
              g.drawImage(img as CanvasImageSource, px.x, px.y);
              g.restore();
            } else (s.outlineView ? renderOutline : renderScene)(g, s.doc, s.res, { view, width: c.width, height: c.height, backgrounds: !engine.state.view.transparencyGrid, rasterOverride: previewMap, pixelRatio: dpr, dim });
          } catch (e) {
            // a rendering failure must never corrupt the document (§67)
            console.error(e);
          }
        }
      }
      if (dirty.current.overlay || (animated && now - lastOverlay > 80)) {
        dirty.current.overlay = false;
        lastOverlay = now;
        const g = o.getContext('2d')!;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, o.width, o.height);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (s) drawOverlay(g, now);
        drawRulers();
      }
    };
    const drawOverlay = (g: CanvasRenderingContext2D, now: number) => {
      const s = engine.active()!;
      const st = engine.state;
      const vm = s.viewMatrix();
      // artboard labels + outlines
      g.font = '11px system-ui, sans-serif';
      const labelInk = document.documentElement.dataset.theme === 'light' ? '#45474f' : 'rgba(205, 207, 214, 0.92)';
      const bl = s.doc.bleed;
      const bleeds = bl.top > 0 || bl.right > 0 || bl.bottom > 0 || bl.left > 0;
      for (const ab of s.doc.artboards) {
        const p = apply(vm, { x: ab.x, y: ab.y });
        const q = apply(vm, { x: ab.x + ab.width, y: ab.y + ab.height });
        if (bleeds) {
          // the bleed: a red outline around the artboard (follows canvas rotation)
          const x0 = ab.x - bl.left, y0 = ab.y - bl.top, x1 = ab.x + ab.width + bl.right, y1 = ab.y + ab.height + bl.bottom;
          const cs = [apply(vm, { x: x0, y: y0 }), apply(vm, { x: x1, y: y0 }), apply(vm, { x: x1, y: y1 }), apply(vm, { x: x0, y: y1 })];
          g.strokeStyle = 'rgba(230, 40, 40, 0.85)';
          g.lineWidth = 1;
          g.beginPath();
          cs.forEach((c, i) => (i ? g.lineTo(c.x, c.y) : g.moveTo(c.x, c.y)));
          g.closePath();
          g.stroke();
        }
        const lp = bleeds ? apply(vm, { x: ab.x - bl.left, y: ab.y - bl.top }) : p;
        // artboard name in the theme's label colour (the old fixed light grey had almost no contrast on the light
        // pasteboard); a single artboard goes unlabelled as in the design mock-up, unless the Artboard tool is in use
        if (s.doc.artboards.length > 1 || st.tool === 'artboard') {
          g.fillStyle = labelInk;
          g.fillText(ab.name, lp.x, lp.y - 5);
        }
        // a dark hairline round the artboard; with several, the active one is the darkest
        g.strokeStyle = ab.id === s.artboardId || s.doc.artboards.length === 1 ? '#161616' : 'rgba(0,0,0,0.4)';
        g.lineWidth = 1;
        g.strokeRect(Math.round(p.x) + 0.5, Math.round(p.y) + 0.5, Math.round(q.x - p.x), Math.round(q.y - p.y));
      }
      // grid: subdivisions (light) when they are far enough apart, gridlines (darker)
      if (st.view.grid) {
        const size = s.doc.grid.size;
        const sub = size / Math.max(1, s.doc.grid.subdivisions);
        const z = s.viewport.zoom;
        const w0 = s.screenToWorld({ x: 0, y: 0 });
        const w1 = s.screenToWorld({ x: o2().width, y: o2().height });
        const lines = (step: number, color: string, skipEvery: number) => {
          g.strokeStyle = color;
          g.beginPath();
          const x0 = Math.floor(Math.min(w0.x, w1.x) / step), y0 = Math.floor(Math.min(w0.y, w1.y) / step);
          for (let i = x0; i * step <= Math.max(w0.x, w1.x); i++) {
            if (skipEvery && i % skipEvery === 0) continue;
            const x = i * step;
            const a = apply(vm, { x, y: Math.min(w0.y, w1.y) }), b = apply(vm, { x, y: Math.max(w0.y, w1.y) });
            g.moveTo(Math.round(a.x) + 0.5, a.y);
            g.lineTo(Math.round(b.x) + 0.5, b.y);
          }
          for (let i = y0; i * step <= Math.max(w0.y, w1.y); i++) {
            if (skipEvery && i % skipEvery === 0) continue;
            const y = i * step;
            const a = apply(vm, { x: Math.min(w0.x, w1.x), y }), b = apply(vm, { x: Math.max(w0.x, w1.x), y });
            g.moveTo(a.x, Math.round(a.y) + 0.5);
            g.lineTo(b.x, Math.round(b.y) + 0.5);
          }
          g.stroke();
        };
        if (s.doc.grid.subdivisions > 1 && sub * z > 6) lines(sub, 'rgba(120,140,255,0.09)', s.doc.grid.subdivisions);
        if (size * z > 6) lines(size, 'rgba(120,140,255,0.22)', 0);
      }
      // pixel grid at high zoom
      if (st.view.pixelGrid && s.viewport.zoom >= 10 && s.viewport.rotation === 0) {
        const w0 = s.screenToWorld({ x: 0, y: 0 });
        const w1 = s.screenToWorld({ x: o2().width, y: o2().height });
        g.strokeStyle = 'rgba(128,128,128,0.25)';
        g.beginPath();
        for (let x = Math.floor(w0.x); x <= w1.x; x++) {
          const a = apply(vm, { x, y: 0 });
          g.moveTo(Math.round(a.x) + 0.5, 0);
          g.lineTo(Math.round(a.x) + 0.5, o2().height);
        }
        for (let y = Math.floor(w0.y); y <= w1.y; y++) {
          const a = apply(vm, { x: 0, y });
          g.moveTo(0, Math.round(a.y) + 0.5);
          g.lineTo(o2().width, Math.round(a.y) + 0.5);
        }
        g.stroke();
      }
      // guides
      if (st.view.guides) {
        const editable = !st.view.guidesLocked;
        drawGuides(g, s, o2().width, o2().height, editable ? s.selectedGuide : null, editable && (st.tool === 'select' || st.tool === 'groupSelect') ? selectHoverGuide() : null);
      }
      // Quick Mask: masked areas in translucent red
      if (s.quickMask) {
        const q = s.quickMask;
        g.save();
        g.transform(vm[0], vm[1], vm[2], vm[3], vm[4], vm[5]);
        g.imageSmoothingEnabled = s.viewport.zoom < 2;
        g.drawImage((previewMap.get(QUICK_MASK_PREVIEW) ?? quickMaskCanvas(q.surface)) as CanvasImageSource, q.x, q.y);
        g.restore();
      }
      // pixel selection: marching ants
      if (s.rasterSelection) {
        const loops = selectionContours(s);
        g.save();
        g.lineWidth = 1;
        for (const [color, offset] of [['#000', 0], ['#fff', 4]] as const) {
          g.strokeStyle = color;
          g.setLineDash([4, 4]);
          g.lineDashOffset = -((now / 60) % 8) + offset;
          g.beginPath();
          for (const loop of loops)
            loop.forEach((p, i) => {
              const q = apply(vm, p);
              if (i) g.lineTo(q.x, q.y);
              else g.moveTo(q.x, q.y);
            });
          g.closePath();
          g.stroke();
        }
        g.restore();
      }
      const ctx = engine.toolContext();
      const tool = engine.tool();
      if (!['select', 'direct', 'pen', 'crop', 'artboard', 'shapeBuilder'].includes(st.tool) && s.selection.length && !s.textEdit) drawSelectionFrame(ctx, g, false);
      tool.overlay?.(ctx, g);
      if (s.textEdit && st.tool !== 'type' && st.tool !== 'typePath') drawTextEditOverlay(ctx, g);
      // smart guides
      if (snapState.lines.length) {
        g.strokeStyle = '#ff4f9a';
        g.lineWidth = 1;
        g.beginPath();
        for (const l of snapState.lines) {
          const a = apply(vm, l.axis === 'x' ? { x: l.pos, y: l.from } : { x: l.from, y: l.pos });
          const b = apply(vm, l.axis === 'x' ? { x: l.pos, y: l.to } : { x: l.to, y: l.pos });
          g.moveTo(a.x, a.y);
          g.lineTo(b.x, b.y);
        }
        g.stroke();
      }
      if (guideDrag.current) {
        g.strokeStyle = '#00c8ff';
        g.setLineDash([4, 4]);
        g.beginPath();
        const gd = guideDrag.current;
        const a = apply(vm, gd.axis === 'x' ? { x: gd.pos, y: 0 } : { x: 0, y: gd.pos });
        if (gd.axis === 'x') {
          g.moveTo(a.x, 0);
          g.lineTo(a.x, o2().height);
        } else {
          g.moveTo(0, a.y);
          g.lineTo(o2().width, a.y);
        }
        g.stroke();
        g.setLineDash([]);
      }
    };
    const o2 = () => engine.ui.viewportSize;
    const contourCache = { mask: null as unknown, loops: [] as Array<Array<{ x: number; y: number }>> };
    const selectionContours = (s: NonNullable<ReturnType<typeof engine.active>>) => {
      if (contourCache.mask !== s.rasterSelection) {
        contourCache.mask = s.rasterSelection;
        contourCache.loops = s.rasterSelection!.contours();
      }
      return contourCache.loops;
    };
    const drawRulers = () => {
      const s = engine.active();
      for (const [ref, axis] of [[rulerX, 'x'], [rulerY, 'y']] as const) {
        const c = ref.current;
        if (!c) continue;
        const dpr = window.devicePixelRatio || 1;
        const len = axis === 'x' ? c.clientWidth : c.clientHeight;
        if (c.width !== Math.round(c.clientWidth * dpr)) c.width = Math.round(c.clientWidth * dpr);
        if (c.height !== Math.round(c.clientHeight * dpr)) c.height = Math.round(c.clientHeight * dpr);
        const g = c.getContext('2d')!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const css = getComputedStyle(c);
        g.fillStyle = css.getPropertyValue('--panel') || '#222';
        g.fillRect(0, 0, c.clientWidth, c.clientHeight);
        if (!s || s.viewport.rotation !== 0) continue;
        const z = s.viewport.zoom;
        const pan = axis === 'x' ? s.viewport.panX - 20 : s.viewport.panY - 20;
        const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
        const step = steps.find((x) => x * z >= 50) ?? 10000;
        g.fillStyle = css.getPropertyValue('--muted') || '#999';
        g.strokeStyle = g.fillStyle;
        g.font = '9px system-ui, sans-serif';
        g.beginPath();
        const start = Math.floor(-pan / z / step) * step;
        for (let v = start; v * z + pan < len; v += step / 5) {
          const p = Math.round(v * z + pan) + 0.5;
          const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
          if (axis === 'x') {
            g.moveTo(p, 20);
            g.lineTo(p, major ? 4 : 14);
            if (major) g.fillText(String(Math.round(v)), p + 2, 10);
          } else {
            g.moveTo(20, p);
            g.lineTo(major ? 4 : 14, p);
            if (major) {
              g.save();
              // the label reads upwards and starts just above its tick, so the first character
              // (a minus sign on negative values) is not drawn on top of the tick line
              g.translate(10, p - 2);
              g.rotate(-Math.PI / 2);
              g.fillText(String(Math.round(v)), 0, 0);
              g.restore();
            }
          }
        }
        g.stroke();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [engine, theme]);

  const toPointer = (e: React.PointerEvent | PointerEvent | React.MouseEvent): ToolPointer => {
    const r = wrap.current!.getBoundingClientRect();
    const screen = { x: e.clientX - r.left, y: e.clientY - r.top };
    const s = engine.active();
    const pe = e as PointerEvent;
    return {
      screen,
      world: s ? s.screenToWorld(screen) : screen,
      button: e.button,
      buttons: e.buttons,
      shift: e.shiftKey,
      alt: e.altKey,
      mod: isMac() ? e.metaKey : e.ctrlKey,
      pressure: pe.pressure ?? 0.5,
      tiltX: pe.tiltX ?? 0,
      tiltY: pe.tiltY ?? 0,
      pointerType: pe.pointerType ?? 'mouse',
      time: e.timeStamp,
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const s = engine.active();
    if (!s) return;
    // palm rejection (§59.4): while a pen is in use, touch contacts are ignored
    // entirely — they must neither draw nor count as a second finger, which
    // would start a pinch and cancel the pen stroke
    if (e.pointerType === 'touch' && penActive.current) {
      rejected.current.add(e.pointerId);
      return;
    }
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    engine.store.set({ contextMenu: null });
    if (pointers.current.size === 2) {
      // two-finger gesture: cancel any tool operation and start pinch/pan
      engine.tool().cancel?.(engine.toolContext());
      const [a, b] = [...pointers.current.values()];
      const r = wrap.current!.getBoundingClientRect();
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top, zoom: s.viewport.zoom, panX: s.viewport.panX, panY: s.viewport.panY };
      return;
    }
    if (e.button === 1 || (e.button === 0 && e.pointerType === 'touch' && engine.state.tool === 'hand')) {
      panDrag.current = { x: e.clientX, y: e.clientY, px: s.viewport.panX, py: s.viewport.panY };
      return;
    }
    if (e.button === 2) return;
    if (e.pointerType === 'pen') penActive.current = true;
    const p = toPointer(e);
    if (engine.state.activeTextNode && engine.state.tool !== 'type' && engine.state.tool !== 'typePath') endTextEdit(engine);
    engine.tool().down?.(engine.toolContext(), p);
    requestRender();
  };
  const penActive = useRef(false);
  const rejected = useRef(new Set<number>());

  const onPointerMove = (e: React.PointerEvent) => {
    const s = engine.active();
    if (!s || rejected.current.has(e.pointerId)) return;
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const r = wrap.current!.getBoundingClientRect();
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
      const pc = pinch.current;
      const k = d / Math.max(1, pc.d);
      const zoom = Math.max(0.01, Math.min(256, pc.zoom * k));
      // keep the world point under the initial centre under the current centre
      const wx = (pc.cx - pc.panX) / pc.zoom, wy = (pc.cy - pc.panY) / pc.zoom;
      s.viewport = { ...s.viewport, zoom, panX: cx - wx * zoom, panY: cy - wy * zoom };
      s.touch();
      return;
    }
    if (panDrag.current) {
      const pd = panDrag.current;
      s.viewport = { ...s.viewport, panX: pd.px + e.clientX - pd.x, panY: pd.py + e.clientY - pd.y };
      s.touch();
      return;
    }
    const tool = engine.tool();
    // coalesced events give brushes the full input resolution (§41)
    const events = e.buttons && 'getCoalescedEvents' in e.nativeEvent ? (e.nativeEvent as PointerEvent).getCoalescedEvents() : [];
    if (events.length > 1 && ['brush', 'eraser', 'clone', 'heal', 'dodge', 'burn', 'sponge', 'smudge', 'lasso'].includes(engine.state.tool)) for (const ce of events) tool.move?.(engine.toolContext(), toPointer(ce));
    else tool.move?.(engine.toolContext(), toPointer(e));
    if (wrap.current) wrap.current.style.cursor = tool.cursor?.(engine.toolContext(), toPointer(e)) ?? 'default';
    dirty.current.overlay = true;
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (rejected.current.delete(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    if (e.pointerType === 'pen') setTimeout(() => (penActive.current = false), 500);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    if (panDrag.current) {
      panDrag.current = null;
      return;
    }
    if (e.button === 2) return;
    engine.tool().up?.(engine.toolContext(), toPointer(e));
    // clicking into the text being edited after using a panel: the keyboard goes back to the text
    if (engine.state.activeTextNode) wrap.current?.querySelector<HTMLTextAreaElement>('textarea.text-input')?.focus({ preventScroll: true });
    requestRender();
  };

  const onPointerCancel = (e: React.PointerEvent) => {
    if (rejected.current.delete(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    pinch.current = null;
    panDrag.current = null;
    engine.tool().cancel?.(engine.toolContext());
    requestRender();
  };

  // wheel: zoom with Ctrl/⌘ or pinch-trackpad, pan otherwise
  useEffect(() => {
    const el = wrap.current!;
    const h = (e: WheelEvent) => {
      const s = engine.active();
      if (!s) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const anchor = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (e.ctrlKey || e.metaKey) {
        const k = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        engine.setZoom(s.viewport.zoom * k, anchor);
      } else if (e.altKey) {
        s.viewport = { ...s.viewport, rotation: s.viewport.rotation + e.deltaY * 0.002 };
        s.touch();
      } else {
        const dx = e.shiftKey ? e.deltaY : e.deltaX;
        const dy = e.shiftKey ? 0 : e.deltaY;
        s.viewport = { ...s.viewport, panX: s.viewport.panX - dx, panY: s.viewport.panY - dy };
        s.touch();
      }
    };
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, [engine]);

  // system clipboard (paste events carry data without permission prompts)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (engine.state.activeTextNode || (e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) return;
      e.preventDefault();
      const { inPlace } = takePendingPaste();
      void engine.guardAsync(() => pasteFromSystem(engine, e.clipboardData, inPlace));
    };
    const onCopy = (e: ClipboardEvent) => {
      if (engine.state.activeTextNode || (e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) return;
      const s = engine.active();
      if (!s?.selection.length && !s?.rasterSelection) return;
      e.preventDefault();
      void copySelection(engine, e.type === 'cut').then(writeSystemClipboard);
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCopy);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCopy);
    };
  }, [engine]);

  const rulerDown = (axis: 'x' | 'y') => (e: React.PointerEvent) => {
    const s = engine.active();
    if (!s) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    guideDrag.current = { axis, pos: 0 };
  };
  const rulerMove = (e: React.PointerEvent) => {
    const s = engine.active();
    const gd = guideDrag.current;
    if (!s || !gd || !e.buttons) return;
    const r = wrap.current!.getBoundingClientRect();
    const w = s.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
    gd.pos = Math.round(gd.axis === 'x' ? w.x : w.y);
    dirty.current.overlay = true;
  };
  const rulerUp = (e: React.PointerEvent) => {
    const gd = guideDrag.current;
    guideDrag.current = null;
    const r = wrap.current!.getBoundingClientRect();
    const inside = e.clientX > r.left && e.clientY > r.top;
    if (gd && inside) engine.guard(() => (gd.id ? moveGuide(engine, gd.id, gd.pos) : addGuide(engine, gd.axis, gd.pos)));
    requestRender();
  };

  return (
    <div className={`viewport-shell${rulers ? ' with-rulers' : ''}`}>
      {rulers && (
        <>
          <div className="ruler-corner" />
          <canvas ref={rulerX} className="ruler ruler-x" aria-label={t('label.rulerH')} onPointerDown={rulerDown('y')} onPointerMove={rulerMove} onPointerUp={rulerUp} />
          <canvas ref={rulerY} className="ruler ruler-y" aria-label={t('label.rulerV')} onPointerDown={rulerDown('x')} onPointerMove={rulerMove} onPointerUp={rulerUp} />
        </>
      )}
      <div
        ref={wrap}
        className="viewport"
        data-testid="viewport"
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={(e) => engine.tool().dblclick?.(engine.toolContext(), toPointer(e))}
        onContextMenu={(e) => {
          e.preventDefault();
          if (engine.active()) engine.store.set({ contextMenu: { x: e.clientX, y: e.clientY } });
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const files = Array.from(e.dataTransfer.files);
          if (!files.length) return;
          const p = engine.active() ? toPointer(e).world : undefined;
          void importFiles(engine, files, p);
        }}
      >
        <canvas ref={main} className="canvas-main" />
        <canvas ref={over} className="canvas-overlay" />
        {!activeId && <div className="viewport-empty">{t('viewport.empty')}</div>}
        <TextInput />
        <IsolationBar />
      </div>
      <CanvasScrollbar axis="y" />
    </div>
  );
}
