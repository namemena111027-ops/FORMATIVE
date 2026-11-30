import { useRef } from 'react';
import { useEditor, useEngine, useTr } from './context';
import { Section } from './ui/controls';
import { LayersPanel } from './panels/LayersPanel';
import { PropertiesPanel, AppearancePanel, ColorPanel, SwatchesPanel, SymbolsPanel, TypographyPanel, EffectsPanel, HistoryPanel, AlignPanel, BrushPanel } from './panels/Panels';
import type { Workspace } from '../app/types';

const PANELS: Record<string, React.ComponentType> = {
  properties: PropertiesPanel,
  appearance: AppearancePanel,
  color: ColorPanel,
  swatches: SwatchesPanel,
  symbols: SymbolsPanel,
  typography: TypographyPanel,
  effects: EffectsPanel,
  layers: LayersPanel,
  history: HistoryPanel,
  align: AlignPanel,
  brush: BrushPanel,
};

/** Which panels each workspace shows (§3, §60). Layout is per-user state and can be reset. */
const WORKSPACE_PANELS: Record<Workspace, string[]> = {
  essentials: ['properties', 'color', 'layers', 'history'],
  vector: ['properties', 'appearance', 'align', 'color', 'swatches', 'symbols', 'layers'],
  raster: ['properties', 'color', 'brush', 'effects', 'layers', 'history'],
  photo: ['properties', 'effects', 'color', 'brush', 'layers', 'history'],
  hybrid: ['properties', 'appearance', 'typography', 'effects', 'align', 'color', 'layers', 'history', 'brush', 'swatches', 'symbols'],
  typography: ['properties', 'typography', 'color', 'swatches', 'layers'],
  illustration: ['properties', 'appearance', 'color', 'swatches', 'symbols', 'brush', 'align', 'layers'],
};

export function PanelDock() {
  const engine = useEngine();
  const t = useTr();
  const ws = useEditor((s) => s.workspace);
  const panels = useEditor((s) => s.panels);
  const width = useEditor((s) => s.dockWidth);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const all = WORKSPACE_PANELS[ws].filter((id) => panels[id]?.visible !== false);
  // Layers is pinned to the bottom of the dock with its own scroll area, as in professional suites
  const ids = all.filter((id) => id !== 'layers');
  const showLayers = all.includes('layers');
  const layersCollapsed = panels.layers?.collapsed ?? false;
  return (
    <aside className="dock" style={{ width }} aria-label={t('label.panels')} data-testid="dock">
      <div
        className="dock-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('label.resizePanels')}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, w: width };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current && e.buttons) engine.store.set({ dockWidth: Math.max(220, Math.min(560, drag.current.w - (e.clientX - drag.current.x))) });
        }}
        onPointerUp={() => (drag.current = null)}
      />
      <div className="dock-scroll">
        {ids.map((id) => {
          const P = PANELS[id];
          const collapsed = panels[id]?.collapsed ?? false;
          return (
            <Section key={id} title={t(`panel.${id}`)} collapsed={collapsed} testId={`panel-${id}`} onToggle={() => engine.store.set((s) => ({ panels: { ...s.panels, [id]: { ...(s.panels[id] ?? { visible: true }), collapsed: !collapsed } } }))}>
              <P />
            </Section>
          );
        })}
      </div>
      {showLayers && (
        <div className={`dock-bottom${layersCollapsed ? ' collapsed' : ''}`}>
          <Section title={t('panel.layers')} collapsed={layersCollapsed} testId="panel-layers" onToggle={() => engine.store.set((s) => ({ panels: { ...s.panels, layers: { ...(s.panels.layers ?? { visible: true }), collapsed: !layersCollapsed } } }))}>
            <LayersPanel />
          </Section>
        </div>
      )}
    </aside>
  );
}
