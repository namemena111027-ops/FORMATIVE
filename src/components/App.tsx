import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { EditorEngine } from '../app/engine';
import { EngineContext, useCoveredByHome, useEditor } from './context';
import { MenuBar, DocTabs, StatusBar, Toasts, CommandPalette, ContextMenu } from './Chrome';
import { ControlBar } from './ControlBar';
import { TaskBar } from './TaskBar';
import { Toolbar } from './Tools';
import { Viewport } from './Viewport';
import { PanelDock } from './PanelDock';
import { Dialogs } from './dialogs/Dialogs';
import { SelectPopupHost } from './ui/SelectPopup';
import { Home } from './Home';
import { installShortcuts } from '../app/shortcuts';
import { Persistence } from '../storage/persistence';
import { TOOLS } from '../tools/registry';
import { setServices, runCommand, resolvedBrightness, COMMANDS, isEnabled } from '../app/commands';
import { importFiles, packageBytes, download } from '../app/ops/io';
import { importFontFile, loadBuiltinFonts } from '../app/ops/fonts';
import { mergedPixels } from '../app/ops/raster';
import { renderScene } from '../engine/render/renderer';
import { createCanvas, ctx2d } from '../engine/render/canvas';
import type { EditorState } from '../app/types';
import { tr } from '../app/i18n';
import { listAutosaves, listProjects } from '../storage/db';
import { traceSource } from '../app/ops/generateVector';
import { effectiveBindings, sanitizeKeymap } from '../app/keymap';
import { defaultPanelStates, isWorkspace, migrateShellPrefs, SHELL_VERSION, sanitizeLayouts, sanitizePanelStates, sanitizeWorkspacePanelStates } from '../app/panelLayout';
import { sanitizeRefPoint } from '../app/ops/vector';

const commandLog: string[] = [];

const PREFS_KEY = 'formative.prefs.v1';
type Prefs = Pick<EditorState, 'theme' | 'lang' | 'workspace' | 'dockWidth' | 'panels' | 'panelStates' | 'view' | 'options' | 'fill' | 'stroke' | 'strokeWidth' | 'keymap' | 'layouts' | 'refPoint' | 'toolbarColumns' | 'dockCollapsed' | 'taskBar'> & { shell?: number };

function loadPrefs(): Partial<Prefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? migrateShellPrefs(JSON.parse(raw) as Partial<Prefs>) : {};
  } catch {
    return {};
  }
}

function savePrefs(s: EditorState) {
  try {
    const p: Prefs = { shell: SHELL_VERSION, theme: s.theme, lang: s.lang, workspace: s.workspace, dockWidth: s.dockWidth, panels: s.panels, panelStates: s.panelStates, view: s.view, options: s.options, fill: s.fill, stroke: s.stroke, strokeWidth: s.strokeWidth, keymap: s.keymap, layouts: s.layouts, refPoint: s.refPoint, toolbarColumns: s.toolbarColumns, dockCollapsed: s.dockCollapsed, taskBar: s.taskBar };
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage may be unavailable (private mode) — prefs are a convenience only */
  }
}

/** The saved panel states of the saved workspace, over that workspace's defaults (panels added since keep their defaults). */
function savedPanels(prefs: Partial<Prefs>): EditorState['panels'] {
  const ws = isWorkspace(prefs.workspace) ? prefs.workspace : 'essentials';
  return { ...defaultPanelStates(ws), ...(sanitizePanelStates(prefs.panels) ?? {}) };
}

/** autosaves newer than their saved project (or of never-saved work) — what the start screen offers to recover */
async function recoverableWork(): Promise<number> {
  try {
    const [auto, ps] = await Promise.all([listAutosaves(), listProjects()]);
    return auto.filter((a) => {
      const p = ps.find((x) => x.id === a.id);
      return !p || a.time > p.modified;
    }).length;
  } catch {
    return 0;
  }
}

function startsAtHome(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('start') === 'home';
}

function defaultLang(): 'zh-TW' | 'en' {
  const l = typeof navigator !== 'undefined' ? navigator.language : 'zh-TW';
  return /^zh/i.test(l) ? 'zh-TW' : 'en';
}

/** the width below which the dock is always iconic (matches the phone rules in app.css) */
function narrowQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : null;
}

export function App() {
  const engine = useMemo(() => {
    const prefs = loadPrefs();
    const e = new EditorEngine({ lang: defaultLang(), ...prefs, options: { ...new EditorEngine().state.options, ...(prefs.options ?? {}) }, keymap: sanitizeKeymap(prefs.keymap), workspace: isWorkspace(prefs.workspace) ? prefs.workspace : 'essentials', layouts: sanitizeLayouts(prefs.layouts), panels: savedPanels(prefs), panelStates: sanitizeWorkspacePanelStates(prefs.panelStates), refPoint: sanitizeRefPoint(prefs.refPoint), toolbarColumns: prefs.toolbarColumns === 1 ? 1 : 2, dockCollapsed: prefs.dockCollapsed === true, taskBar: prefs.taskBar !== false, narrow: narrowQuery()?.matches ?? false });
    // the link opens straight into the workspace with a new untitled A3 document, as in the owner's design
    // (its artboard and its 59.12 % zoom, both on screen there, fit A3 at that zoom and no other page size)
    // (`?start=home` opens the start screen instead, as do File ▸ Projects and closing every document)
    if (!startsAtHome()) e.newDocument({ name: tr(e.state.lang, 'doc.untitled', e.nextUntitled()), width: 297, height: 420, units: 'mm', ppi: 72, background: { r: 255, g: 255, b: 255, a: 1 } });
    // the first notification of every visit says where the work is kept (the bell shows it as unread, as the
    // owner's design does, until the list is opened)
    e.notice('info', 'about.privacy', 'home.localFirst');
    return e;
  }, []);
  // phone-narrow windows keep the desktop arrangement (tools left, panels right) with the dock shown as icons
  useEffect(() => {
    const q = narrowQuery();
    if (!q) return;
    const on = () => engine.state.narrow !== q.matches && engine.store.set({ narrow: q.matches, stripOpen: null });
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, [engine]);
  const persistence = useMemo(() => new Persistence(engine), [engine]);
  const fileInput = useRef<HTMLInputElement>(null);
  const placeInput = useRef<HTMLInputElement>(null);
  const traceInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // test & automation hook (local only; exposes nothing beyond what the UI can do)
    (window as unknown as { __formative?: unknown }).__formative = {
      engine,
      persistence,
      run: (id: string) => runCommand(engine, id),
      /** every command id and whether it is enabled now (error sweep test) */
      commands: () => COMMANDS.map((c) => ({ id: c.id, menu: c.menu, enabled: isEnabled(engine, c) === true })),
      /** every registered tool id (error sweep test) */
      tools: () => TOOLS.map((t) => t.meta.id),
      /** effective key bindings of the current keymap */
      keymap: () => effectiveBindings(engine.state.keymap),
      /** record dispatched command ids instead of running them (shortcut tests) */
      recordCommands: (on: boolean) => {
        commandLog.length = 0;
        engine.commandSpy = on ? (id: string) => (commandLog.push(id), true) : null;
      },
      commandLog: () => commandLog.splice(0),
      /** benchmark hook: full-viewport render time in ms (same code path as the editor) */
      renderTime: (w = 1280, h = 800) => {
        const s = engine.active();
        if (!s) return -1;
        const c = createCanvas(w, h);
        const g = ctx2d(c);
        const t0 = performance.now();
        renderScene(g, s.doc, s.res, { view: s.viewMatrix(), width: w, height: h, backgrounds: true });
        g.getImageData(0, 0, 1, 1); // force GPU flush
        return performance.now() - t0;
      },
      sample: (x: number, y: number) => {
        const s = engine.active();
        return s ? Array.from(mergedPixels(s, { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 }).data) : null;
      },
    };
    void loadBuiltinFonts().then(() => engine.notify());
    // work that was never saved (e.g. after a crash) is offered on the start screen; when the
    // app opened on a new document instead, a lasting notice leads there
    if (!startsAtHome())
      void recoverableWork().then((n) => {
        if (n > 0) engine.toast('warning', 'toast.recoveryAvailable', undefined, { label: 'action.showRecovery', run: () => engine.store.set({ home: true }) }, true);
      });
    setServices({
      save: async (target) => {
        const s = target ?? engine.active();
        if (s) await persistence.save(s);
      },
      revert: async () => {
        const s = engine.active();
        if (s) await persistence.revert(s);
      },
      saveAs: async () => {
        const s = engine.active();
        if (!s) return;
        const bytes = await packageBytes(s);
        const picker = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
        if (picker) {
          try {
            const h = await picker({ suggestedName: `${s.doc.name}.formative`, types: [{ description: 'FORMATIVE', accept: { 'application/vnd.formative+zip': ['.formative'] } }] });
            const w = await h.createWritable();
            await w.write(bytes as BlobPart);
            await w.close();
            s.fileHandle = h;
            await persistence.save(s);
            return;
          } catch (e) {
            if ((e as Error).name === 'AbortError') return;
          }
        }
        download(new Blob([bytes as BlobPart], { type: 'application/vnd.formative+zip' }), `${s.doc.name}.formative`);
      },
      openFilePicker: () => fileInput.current?.click(),
      placeFilePicker: () => placeInput.current?.click(),
      traceFilePicker: () => traceInput.current?.click(),
      fontFilePicker: () => fontInput.current?.click(),
    });
    const off = installShortcuts(engine);
    const unload = (e: BeforeUnloadEvent) => {
      if (engine.allSessions().some((s) => s.dirty)) {
        // flush recovery snapshots and ask the browser to confirm leaving (§12.4)
        for (const s of engine.allSessions()) void persistence.autosave(s);
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    const unsub = engine.store.subscribe(() => savePrefs(engine.state));
    return () => {
      off();
      unsub();
      window.removeEventListener('beforeunload', unload);
    };
  }, [engine, persistence]);

  return (
    <EngineContext.Provider value={engine}>
      <Shell />
      <Home persistence={persistence} />
      <input ref={fileInput} type="file" hidden accept=".formative,.psd,.svg,.pdf,.ai,application/pdf,image/png,image/jpeg,image/webp,image/gif,image/svg+xml" multiple data-testid="file-open" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; void importFiles(engine, f); }} />
      <input ref={placeInput} type="file" hidden accept=".svg,image/png,image/jpeg,image/webp,image/gif,image/svg+xml" multiple data-testid="file-place" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; void importFiles(engine, f); }} />
      <input
        ref={traceInput}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp,image/gif"
        data-testid="file-trace"
        onChange={(e) => {
          const f = Array.from(e.target.files ?? []).slice(0, 1);
          e.target.value = '';
          // place the picture, then trace it: Generate Vector opens for the placed (selected) image
          void importFiles(engine, f).then(() => {
            if (!traceSource(engine).startsWith('reason.')) engine.dialog({ kind: 'generate-vector' });
          });
        }}
      />
      <input ref={fontInput} type="file" hidden accept=".ttf,.otf,.woff,font/ttf,font/otf,font/woff" data-testid="file-font" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void engine.guardAsync(() => importFontFile(engine, f)); }} />
    </EngineContext.Provider>
  );
}

function Shell() {
  const theme = useEditor((s) => s.theme);
  const lang = useEditor((s) => s.lang);
  const focus = useEditor((s) => s.focusMode);
  const warn = useEditor((s) => s.storageWarning);
  const covered = useCoveredByHome();
  // before the first paint: no flash of the other theme after a reload
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = resolvedBrightness(theme);
    document.documentElement.lang = lang;
    document.title = tr(lang, 'app.title');
  }, [theme, lang]);
  return (
    <div className={`app${focus ? ' focus' : ''}`}>
      <MenuBar />
      {!focus && <ControlBar />}
      <div className="workarea" inert={covered}>
        {!focus && <Toolbar />}
        <main className="center">
          <DocTabs />
          <Viewport />
          {!focus && <TaskBar />}
          <StatusBar />
        </main>
        {!focus && <PanelDock />}
      </div>
      {warn && <div className="banner warn">{tr(lang, warn)}</div>}
      <Dialogs />
      <CommandPalette />
      <ContextMenu />
      <SelectPopupHost />
      <Toasts />
    </div>
  );
}
