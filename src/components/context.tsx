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
