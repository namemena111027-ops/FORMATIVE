import { createContext, useContext } from 'react';
import type { EditorEngine } from '../app/engine';
import type { EditorState } from '../app/types';
import { useStore } from '../app/store';
import { useT } from '../app/i18n';
import type { DocSession } from '../app/session';

export const EngineContext = createContext<EditorEngine | null>(null);

export function useEngine(): EditorEngine {
  const e = useContext(EngineContext);
  if (!e) throw new Error('EngineContext missing');
  return e;
}

export function useEditor<T>(sel: (s: EditorState) => T): T {
  return useStore(useEngine().store, sel);
}

/** Active session; re-renders on any session change (rev). */
export function useSession(): DocSession | null {
  const engine = useEngine();
  useEditor((s) => s.rev);
  return engine.active();
}

export function useTr() {
  return useT(useEngine());
}

/**
 * True while the start screen (Home, a fixed layer over the whole window) covers the editor.
 * The covered editor chrome — menu bar, Control bar, work area, status bar — is then made
 * `inert`: Tab cannot reach controls nobody can see, and assistive technology does not read
 * them out behind the start screen. Dialogs, the command palette, the context menu and toasts
 * are not covered (dialogs open above the start screen) and stay live.
 */
export function useCoveredByHome(): boolean {
  return useEditor((s) => s.home);
}
