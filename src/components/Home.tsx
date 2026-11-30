import { useCallback, useEffect, useState } from 'react';
import { useEditor, useEngine, useTr } from './context';
import { Icon } from './ui/Icon';
import { listProjects, listAutosaves, deleteProject, renameProject, storageEstimate, requestPersistence, type ProjectMeta, type AutosaveRecord, loadProject, saveProject } from '../storage/db';
import { onBroadcast } from '../storage/tabLock';
import type { Persistence } from '../storage/persistence';
import { runCommand } from '../app/commands';
import { TEMPLATES } from '../features/templates';
import { download } from '../app/ops/io';
import { newId } from '../core/document/ids';

function thumbUrl(t: Uint8Array | null): string | undefined {
  if (!t) return undefined;
  return URL.createObjectURL(new Blob([t as BlobPart], { type: 'image/png' }));
}

/** Start screen / project manager (§55): recent projects, recovery, storage status. */
export function Home({ persistence }: { persistence: Persistence }) {
  const engine = useEngine();
  const t = useTr();
  const open = useEditor((s) => s.home);
  const sessions = useEditor((s) => s.sessions);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [recoveries, setRecoveries] = useState<AutosaveRecord[]>([]);
  const [est, setEst] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string | undefined>>({});
  const refresh = useCallback(async () => {
    const ps = await listProjects();
    setProjects(ps);
    const auto = await listAutosaves();
    // recovery is offered when an autosave is newer than the saved file (or there is no saved file)
    setRecoveries(auto.filter((a) => {
      const p = ps.find((x) => x.id === a.id);
      return !p || a.time > p.modified;
    }));
    setEst(await storageEstimate());
    setThumbs(Object.fromEntries(ps.map((p) => [p.id, thumbUrl(p.thumbnail)])));
  }, []);
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);
  useEffect(() => onBroadcast(() => void refresh()), [refresh]);
  useEffect(() => () => Object.values(thumbs).forEach((u) => u && URL.revokeObjectURL(u)), [thumbs]);
  if (!open) return null;
  const fmt = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  return (
    <div className="home" data-testid="home">
      <div className="home-inner">
        <header className="home-head">
          <div className="brand big"><Icon name="formative" size={30} /> FORMATIVE</div>
          <p className="muted">{t('home.tagline')}</p>
          {sessions.length > 0 && (
            <button type="button" className="btn" onClick={() => engine.store.set({ home: false })} data-testid="home-back">
              {t('home.back')}
            </button>
          )}
        </header>
        <div className="home-actions">
          <button type="button" className="btn primary big" onClick={() => runCommand(engine, 'file.new')} data-testid="home-new">
            <Icon name="plus" /> {t('cmd.file.new')}
          </button>
          <button type="button" className="btn big" onClick={() => runCommand(engine, 'file.open')} data-testid="home-open">
            <Icon name="folder" /> {t('home.openFile')}
          </button>
          {TEMPLATES.map((tp) => (
            <button key={tp.id} type="button" className="btn big ghost" onClick={() => void engine.guardAsync(() => tp.build(engine))} data-testid={`home-template-${tp.id}`}>
              <Icon name={tp.icon} /> {t(`template.${tp.id}`)}
            </button>
          ))}
        </div>
        {recoveries.length > 0 && (
          <section className="home-section recovery" data-testid="recovery">
            <h3>{t('home.recovery')}</h3>
            <p className="muted">{t('home.recoveryHint')}</p>
            {recoveries.map((r) => {
              const p = projects.find((x) => x.id === r.id);
              return (
                <div key={r.id} className="project-row">
                  <span>{p?.name ?? t('home.unsavedProject')}</span>
                  <span className="muted">{new Date(r.time).toLocaleString()}</span>
                  <button type="button" className="btn small primary" data-testid="recover" onClick={() => void engine.guardAsync(async () => { await persistence.recover(r.id); engine.store.set({ home: false }); })}>{t('action.recover')}</button>
                  <button type="button" className="btn small" onClick={() => void persistence.discardRecovery(r.id).then(refresh)}>{t('action.discard')}</button>
                </div>
              );
            })}
          </section>
        )}
        <section className="home-section">
          <h3>{t('home.recent')}</h3>
          {!projects.length && <p className="muted">{t('home.noProjects')}</p>}
          <div className="project-grid">
            {projects.map((p) => (
              <div key={p.id} className="project-card" data-testid="project-card">
                <button type="button" className="project-thumb" onClick={() => void engine.guardAsync(async () => { await persistence.openProject(p.id); engine.store.set({ home: false }); })} aria-label={`${t('action.open')} ${p.name}`}>
                  {thumbs[p.id] ? <img src={thumbs[p.id]} alt="" /> : <Icon name="image" size={32} />}
                </button>
                <div className="project-meta">
                  <strong title={p.name}>{p.name}</strong>
                  <span className="muted">{new Date(p.modified).toLocaleString()} · {fmt(p.size)}</span>
                </div>
                <div className="project-actions">
                  <button type="button" className="icon-btn small" title={t('action.rename')} aria-label={t('action.rename')} onClick={() => engine.dialog({ kind: 'prompt', title: 'action.rename', label: 'label.name', value: p.name, onSubmit: (v) => void renameProject(p.id, v).then(refresh) })}>✎</button>
                  <button type="button" className="icon-btn small" title={t('action.duplicate')} aria-label={t('action.duplicate')} onClick={() => void (async () => { const b = await loadProject(p.id); if (b) await saveProject({ ...p, id: newId('doc'), name: `${p.name} copy`, modified: new Date().toISOString() }, b); await refresh(); })()}>⧉</button>
                  <button type="button" className="icon-btn small" title={t('action.download')} aria-label={t('action.download')} onClick={() => void loadProject(p.id).then((b) => b && download(new Blob([b as BlobPart]), `${p.name}.formative`))}><Icon name="download" size={13} /></button>
                  <button type="button" className="icon-btn small" title={t('action.delete')} aria-label={t('action.delete')} onClick={() => engine.dialog({ kind: 'confirm', title: 'confirm.deleteProjectTitle', message: 'confirm.deleteProjectBody', confirmLabel: 'action.delete', danger: true, onConfirm: () => void deleteProject(p.id).then(refresh) })}><Icon name="trash" size={13} /></button>
                </div>
              </div>
            ))}
          </div>
        </section>
        <footer className="home-foot muted">
          {est && <span>{t('home.storage', fmt(est.usage), fmt(est.quota))}{est.persisted ? ` · ${t('home.persisted')}` : ''}</span>}
          {est && !est.persisted && <button type="button" className="btn small ghost" onClick={() => void requestPersistence().then(refresh)}>{t('home.persist')}</button>}
          <span>{t('home.localFirst')}</span>
        </footer>
      </div>
    </div>
  );
}
