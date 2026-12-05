import type { EditorEngine } from '../app/engine';
import type { DocSession } from '../app/session';
import { packageBytes, thumbnail, download } from '../app/ops/io';
import { FORMAT_VERSION } from '../core/document/types';
import { saveProject, writeAutosave, loadProject, readAutosave, StorageError, clearAutosave } from './db';
import { acquireProjectLock, releaseProjectLock, broadcast } from './tabLock';

/**
 * Save / autosave orchestration (§52). Saves capture the revision they
 * serialize, so a change made while saving is never marked as saved (§81.5).
 */
export class Persistence {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private saving = new Set<string>();
  /** projects whose lock this tab keeps while a session is swapped for another (Revert) */
  private keepLock = new Set<string>();
  autosaveDelay = 2500;

  constructor(private engine: EditorEngine) {
    engine.onSessionCommit = (s) => this.scheduleAutosave(s);
    engine.onSessionOpen = (s) => {
      acquireProjectLock(s.projectId).then((ok) => {
        if (!ok) {
          s.readOnly = true;
          s.readOnlyReason = 'toast.openElsewhere';
          engine.toast('warning', 'toast.openElsewhere', s.doc.name, undefined, true);
          s.touch();
        }
      });
    };
    engine.onSessionClose = (s) => {
      const t = this.timers.get(s.id);
      if (t) clearTimeout(t);
      if (!this.keepLock.has(s.projectId)) releaseProjectLock(s.projectId);
    };
  }

  scheduleAutosave(s: DocSession): void {
    if (s.readOnly) return;
    const prev = this.timers.get(s.id);
    if (prev) clearTimeout(prev);
    this.timers.set(s.id, setTimeout(() => void this.autosave(s), this.autosaveDelay));
  }

  /** Recovery snapshot — never touches the saved file. Skipped during drags (open transactions). */
  async autosave(s: DocSession): Promise<void> {
    if (!s.dirty || s.readOnly || this.saving.has(s.id) || s.autosavedRev === s.doc.rev) return;
    if (s.inTransaction) {
      this.scheduleAutosave(s);
      return;
    }
    const rev = s.doc.rev;
    try {
      const bytes = await packageBytes(s, 1, false);
      await writeAutosave({ id: s.projectId, time: new Date().toISOString(), rev, bytes });
      s.autosavedRev = rev;
    } catch (e) {
      if (e instanceof StorageError && e.quota) this.engine.store.set({ storageWarning: 'storage.quota' });
      console.warn('Autosave failed', e);
    }
  }

  async save(s: DocSession): Promise<boolean> {
    if (s.readOnly) {
      this.engine.toast('warning', s.readOnlyReason || 'toast.readOnly');
      return false;
    }
    if (this.saving.has(s.id)) return false;
    this.saving.add(s.id);
    if (s.inTransaction) s.commit();
    const rev = s.doc.rev;
    s.saveState = 'saving';
    s.touch();
    try {
      const bytes = await packageBytes(s, 6, true);
      const thumb = await thumbnail(s, 192);
      await saveProject({ id: s.projectId, name: s.doc.name, created: s.doc.created, modified: new Date().toISOString(), size: bytes.byteLength, rev, thumbnail: thumb, formatVersion: FORMAT_VERSION }, bytes);
      if (s.fileHandle) {
        const w = await s.fileHandle.createWritable();
        await w.write(bytes as BlobPart);
        await w.close();
      }
      s.markSaved(rev);
      broadcast({ type: 'saved', id: s.projectId });
      return true;
    } catch (e) {
      s.saveState = 'failed';
      s.touch();
      const quota = e instanceof StorageError && e.quota;
      this.engine.toast('error', quota ? 'storage.quota' : 'error.saveFailed', (e as Error).message, {
        label: 'action.downloadBackup',
        run: () => void packageBytes(s).then((b) => download(new Blob([b as BlobPart]), `${s.doc.name}.formative`)),
      }, true);
      return false;
    } finally {
      this.saving.delete(s.id);
    }
  }

  async openProject(id: string): Promise<DocSession | null> {
    const existing = this.engine.allSessions().find((x) => x.projectId === id);
    if (existing) {
      this.engine.activate(existing.id);
      return existing;
    }
    const bytes = await loadProject(id);
    if (!bytes) throw new Error('error.projectMissing');
    const s = await this.engine.openPackage(bytes, { projectId: id });
    s.markSaved(s.doc.rev);
    return s;
  }

  /**
   * File ▸ Revert: replace the document with its last saved version. The saved
   * version is opened first, so a file that cannot be read leaves the open
   * document untouched; then the edited session is closed (its unsaved changes
   * and recovery snapshot are dropped) and the new one takes its tab. This tab
   * keeps the project lock throughout.
   */
  async revert(s: DocSession): Promise<DocSession> {
    if (s.readOnly) throw new Error(s.readOnlyReason || 'toast.readOnly');
    const bytes = await loadProject(s.projectId);
    if (!bytes) throw new Error('error.neverSaved');
    const pid = s.projectId;
    const order = this.engine.state.sessions;
    const at = order.indexOf(s.id);
    const n = await this.engine.openPackage(bytes, { projectId: pid });
    n.markSaved(n.doc.rev);
    this.keepLock.add(pid);
    try {
      this.engine.closeSession(s.id, true);
    } finally {
      this.keepLock.delete(pid);
    }
    await clearAutosave(pid);
    // the reverted document stays where the tab was
    this.engine.store.set((st) => {
      const rest = st.sessions.filter((x) => x !== n.id);
      rest.splice(Math.max(0, Math.min(at, rest.length)), 0, n.id);
      return { sessions: rest, activeId: n.id, home: false };
    });
    this.engine.notify();
    return n;
  }

  async recover(id: string): Promise<DocSession | null> {
    const rec = await readAutosave(id);
    if (!rec) return null;
    const s = await this.engine.openPackage(rec.bytes, { projectId: id });
    // recovered content is unsaved until the user saves it
    s.savedRev = -1;
    s.saveState = 'recovery';
    s.touch();
    return s;
  }

  async discardRecovery(id: string): Promise<void> {
    await clearAutosave(id);
  }
}
