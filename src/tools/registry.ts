import type { Tool } from './types';
import type { ToolId } from '../app/types';
import { selectTool, groupSelectTool } from './select';
import { vectorLassoTool, vectorWandTool } from './vectorSelectTools';
import { directTool, penTool, addAnchorTool, deleteAnchorTool, convertAnchorTool, curvatureTool } from './pathTools';
import { rectTool, roundRectTool, ellipseTool, lineTool, polygonTool, starTool, arcTool, spiralTool } from './shapeTools';
import { typeTool, typePathTool } from './typeTools';
import {
  brushTool, eraserTool, cloneTool, healTool, dodgeTool, burnTool, spongeTool, smudgeTool, liquifyTool, marqueeRectTool, marqueeEllipseTool,
  lassoTool, polyLassoTool, magicWandTool, eyedropperTool, gradientTool, handTool, zoomTool, paintBucketTool, magicEraserTool,
} from './rasterTools';
import { cropTool, shapeBuilderTool, artboardTool } from './miscTools';
import { distortTool } from './distortTool';
import { quickSelectTool } from './quickSelectTool';
import { warpTool } from './warpTool';
import { livePaintTool } from './livePaintTool';
import { objectSelectTool } from './objectSelectTool';
import { pencilTool, scissorsTool } from './pencilTools';
import { joinTool, knifeTool, pathEraserTool, smoothTool } from './pathBrushTools';
import { rotateTool, reflectTool, scaleTool, shearTool } from './transformTools';
import { widthTool } from './widthTool';
import { rectGridTool, polarGridTool } from './gridTools';
import { freeTransformTool } from './freeTransformTool';

/** Tool Registry (§63): every tool declares id, icon, shortcut, workspaces, maturity and handlers. */
export const TOOLS: Tool[] = [
  selectTool, directTool, groupSelectTool, vectorWandTool, vectorLassoTool, artboardTool,
  penTool, curvatureTool, addAnchorTool, deleteAnchorTool, convertAnchorTool, pencilTool, smoothTool, pathEraserTool, joinTool, scissorsTool, knifeTool, widthTool,
  typeTool, typePathTool,
  rectTool, roundRectTool, ellipseTool, lineTool, polygonTool, starTool, arcTool, spiralTool, rectGridTool, polarGridTool,
  shapeBuilderTool, livePaintTool,
  rotateTool, reflectTool, scaleTool, shearTool, freeTransformTool,
  marqueeRectTool, marqueeEllipseTool, lassoTool, polyLassoTool, magicWandTool, cropTool,
  brushTool, eraserTool, magicEraserTool, paintBucketTool, cloneTool, healTool, dodgeTool, burnTool, spongeTool, smudgeTool, liquifyTool, distortTool, quickSelectTool, objectSelectTool, warpTool,
  gradientTool, eyedropperTool, handTool, zoomTool,
];

const byId = new Map<ToolId, Tool>(TOOLS.map((t) => [t.meta.id, t]));

export function getTool(id: ToolId): Tool {
  const t = byId.get(id);
  if (!t) throw new Error(`Unknown tool ${id}`);
  return t;
}

/**
 * Toolbar layout: one button per group (its first tool until another is
 * used; the rest in the group's flyout), in one continuous two-column grid
 * in the order of the design mock-up. `section` names the group's kind
 * (selection, drawing, modifying, pixel tools, navigation) for the All Tools
 * drawer.
 */
export const TOOLBAR: Array<{ group: string; tools: ToolId[]; section: number }> = [
  // The toolbar of the design mock-up: two columns, row by row (left, right).
  // Tools with no slot of their own live in a slot's group (press and hold, or right-click).
  { section: 0, group: 'select', tools: ['select'] },
  { section: 0, group: 'direct', tools: ['direct', 'groupSelect'] },
  { section: 0, group: 'wand', tools: ['vectorWand', 'magicWand', 'quickSelect', 'objectSelect'] },
  { section: 0, group: 'lasso', tools: ['vectorLasso', 'lasso', 'polyLasso'] },
  { section: 1, group: 'pen', tools: ['pen', 'addAnchor', 'deleteAnchor', 'convertAnchor'] },
  { section: 1, group: 'curvature', tools: ['curvature'] },
  { section: 1, group: 'type', tools: ['type', 'typePath'] },
  { section: 1, group: 'line', tools: ['line', 'arc', 'spiral', 'rectGrid', 'polarGrid'] },
  { section: 1, group: 'shape', tools: ['rect', 'roundRect', 'ellipse', 'polygon', 'star'] },
  { section: 3, group: 'brush', tools: ['brush'] },
  { section: 1, group: 'pencil', tools: ['pencil', 'smooth', 'pathEraser', 'join'] },
  { section: 3, group: 'eraser', tools: ['eraser', 'magicEraser'] },
  { section: 2, group: 'rotate', tools: ['rotate', 'reflect'] },
  { section: 2, group: 'scale', tools: ['scale', 'shear'] },
  { section: 2, group: 'width', tools: ['width'] },
  { section: 2, group: 'freeTransform', tools: ['freeTransform'] },
  { section: 2, group: 'shapeBuilder', tools: ['shapeBuilder', 'livePaint'] },
  { section: 3, group: 'distort', tools: ['distort', 'warp', 'liquify'] },
  { section: 3, group: 'marquee', tools: ['marqueeRect', 'marqueeEllipse'] },
  { section: 2, group: 'gradient', tools: ['gradient', 'paintBucket'] },
  { section: 3, group: 'retouch', tools: ['clone', 'heal'] },
  { section: 2, group: 'eyedropper', tools: ['eyedropper'] },
  { section: 3, group: 'tone', tools: ['dodge', 'burn', 'sponge'] },
  { section: 3, group: 'smudge', tools: ['smudge'] },
  { section: 3, group: 'crop', tools: ['crop'] },
  { section: 2, group: 'artboard', tools: ['artboard'] },
  { section: 1, group: 'scissors', tools: ['scissors', 'knife'] },
  { section: 4, group: 'hand', tools: ['hand'] },
  // (the Edit Toolbar button takes the slot left of Zoom)
  { section: 4, group: 'zoom', tools: ['zoom'] },
];

/** The toolbar group a tool belongs to (the flyout it appears in). */
export function toolbarGroup(id: ToolId): string | undefined {
  return TOOLBAR.find((g) => g.tools.includes(id))?.group;
}

/** Sections of the All Tools drawer (the toolbar's sections, named). */
export const TOOL_SECTIONS = ['select', 'draw', 'modify', 'pixels', 'navigate'] as const;
