import type { EditorEngine } from '../app/engine';
import type { DocSession } from '../app/session';
import type { ToolId, Workspace } from '../app/types';
import type { Vec2 } from '../core/geometry/vec';

export interface ToolMeta {
  id: ToolId;
  icon: string;
  shortcut?: string;
  /** nested tool group shown under one toolbar button */
  group?: string;
  workspaces: Workspace[] | 'all';
  maturity: 'stable' | 'beta' | 'experimental';
  /** what the tool needs to work, shown as a disabled reason */
  requires?: 'vector' | 'pixels' | 'none';
}

export interface ToolPointer {
  screen: Vec2;
  world: Vec2;
  button: number;
  buttons: number;
  shift: boolean;
  alt: boolean;
  /** Ctrl on Windows/Linux, ⌘ on macOS */
  mod: boolean;
  pressure: number;
  tiltX: number;
  tiltY: number;
  pointerType: string;
  time: number;
}

export interface ToolCtx {
  engine: EditorEngine;
  session: DocSession | null;
}

export interface Tool {
  meta: ToolMeta;
  cursor?(ctx: ToolCtx, e?: ToolPointer): string;
  down?(ctx: ToolCtx, e: ToolPointer): void;
  /** hover (buttons = 0) and drag */
  move?(ctx: ToolCtx, e: ToolPointer): void;
  up?(ctx: ToolCtx, e: ToolPointer): void;
  dblclick?(ctx: ToolCtx, e: ToolPointer): void;
  /** return true when handled (prevents global shortcuts) */
  key?(ctx: ToolCtx, e: KeyboardEvent): boolean;
  /** key released (e.g. ending a Space-modified drag); return true when handled */
  keyUp?(ctx: ToolCtx, e: KeyboardEvent): boolean;
  /** Esc, pointercancel, tool switch, window blur, document switch */
  cancel?(ctx: ToolCtx): void;
  activate?(ctx: ToolCtx): void;
  deactivate?(ctx: ToolCtx): void;
  /** true when a temporary (spring-loaded) switch may leave this tool's in-progress state alone */
  suspendable?(ctx: ToolCtx): boolean;
  /** overlay in screen space (CSS px) */
  overlay?(ctx: ToolCtx, g: CanvasRenderingContext2D): void;
}
