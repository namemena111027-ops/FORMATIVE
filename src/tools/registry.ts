import type { Tool } from './types';
import type { ToolId } from '../app/types';
import { selectTool, groupSelectTool } from './select';
import { vectorLassoTool, vectorWandTool } from './vectorSelectTools';
import { directTool, penTool, addAnchorTool, deleteAnchorTool, convertAnchorTool, curvatureTool } from './pathTools';
import { rectTool, roundRectTool, ellipseTool, lineTool, polygonTool, starTool, arcTool, spiralTool } from './shapeTools';
import { typeTool, typePathTool } from './typeTools';
import {
  brushTool, eraserTool, cloneTool, healTool, dodgeTool, burnTool, spongeTool, liquifyTool, marqueeRectTool, marqueeEllipseTool,
  lassoTool, polyLassoTool, magicWandTool, eyedropperTool, gradientTool, handTool, zoomTool,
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
  brushTool, eraserTool, cloneTool, healTool, dodgeTool, burnTool, spongeTool, liquifyTool, distortTool, quickSelectTool, objectSelectTool, warpTool,
  gradientTool, eyedropperTool, handTool, zoomTool,
];

const byId = new Map<ToolId, Tool>(TOOLS.map((t) => [t.meta.id, t]));

export function getTool(id: ToolId): Tool {
  const t = byId.get(id);
  if (!t) throw new Error(`Unknown tool ${id}`);
  return t;
}

/** Toolbar layout: one button per group (first member shown until another is used). */
export const TOOLBAR: Array<{ group: string; tools: ToolId[] }> = [
  { group: 'select', tools: ['select'] },
  { group: 'direct', tools: ['direct', 'groupSelect'] },
  { group: 'vectorWand', tools: ['vectorWand'] },
  { group: 'vectorLasso', tools: ['vectorLasso'] },
  { group: 'artboard', tools: ['artboard'] },
  { group: 'pen', tools: ['pen', 'curvature', 'addAnchor', 'deleteAnchor', 'convertAnchor'] },
  { group: 'pencil', tools: ['pencil', 'smooth', 'pathEraser', 'join'] },
  { group: 'scissors', tools: ['scissors', 'knife'] },
  { group: 'width', tools: ['width'] },
  { group: 'type', tools: ['type', 'typePath'] },
  { group: 'shape', tools: ['rect', 'roundRect', 'ellipse', 'line', 'polygon', 'star', 'arc', 'spiral', 'rectGrid', 'polarGrid'] },
  { group: 'shapeBuilder', tools: ['shapeBuilder', 'livePaint'] },
  { group: 'rotate', tools: ['rotate', 'reflect'] },
  { group: 'scale', tools: ['scale', 'shear'] },
  { group: 'freeTransform', tools: ['freeTransform'] },
  { group: 'marquee', tools: ['marqueeRect', 'marqueeEllipse'] },
  { group: 'lasso', tools: ['lasso', 'polyLasso'] },
  { group: 'magicWand', tools: ['magicWand', 'quickSelect', 'objectSelect'] },
  { group: 'crop', tools: ['crop', 'distort', 'warp'] },
  { group: 'brush', tools: ['brush'] },
  { group: 'eraser', tools: ['eraser'] },
  { group: 'retouch', tools: ['clone', 'heal'] },
  { group: 'tone', tools: ['dodge', 'burn', 'sponge'] },
  { group: 'liquify', tools: ['liquify'] },
  { group: 'gradient', tools: ['gradient'] },
  { group: 'eyedropper', tools: ['eyedropper'] },
  { group: 'hand', tools: ['hand'] },
  { group: 'zoom', tools: ['zoom'] },
];
