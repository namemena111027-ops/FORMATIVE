import { useEffect, useMemo, useState } from 'react';
import { useEngine, useSession, useTr } from '../context';
import { Check, Row, Select } from '../ui/controls';
import {
  OT_ALTERNATES, OT_FIGURES, OT_POSITIONS, applyAlternate, currentTextStyle, insertGlyph, otFigure, otPosition, setOTFigure, setOTPosition, toggleOTFeature,
  type OTFigure, type OTPosition,
} from '../../app/ops/text';
import { resolveFamily } from '../../app/ops/fonts';
import { createText } from '../../core/document/factory';
import type { OTFeature, TextStyle } from '../../core/document/types';
import type { OTFace } from '../../engine/text/opentype';
import type { DocSession } from '../../app/session';

/** re-render when a font file finishes loading (the resources announce it) */
function useFontLoads(s: DocSession | null): void {
  const [, tick] = useState(0);
  useEffect(() => s?.res.onChange(() => tick((x) => x + 1)), [s]);
}

/** where the panels say what font file they read, or why they cannot */
function FontStatus({ s, st }: { s: DocSession; st: TextStyle }) {
  const t = useTr();
  const src = s.res.fontFiles.source(st);
  const face = s.res.fontFiles.face(st);
  if (!src) return <div className="warn small" data-testid="ot-status">{t('ot.unreadable', resolveFamily(st.fontFamily).used)}</div>;
  if (!face) return <div className="small muted" data-testid="ot-status">{t('ot.loading', src.family)}</div>;
  return <div className="small muted" data-testid="ot-status">{t('ot.font', src.family)}</div>;
}

const TOGGLES: Array<[OTFeature, string]> = [
  ['liga', 'fi'], ['calt', 'ct'], ['dlig', 'st'], ['swsh', 'Sw'], ['salt', 'a'], ['titl', 'T'], ['ordn', '1ª'], ['frac', '½'],
];
const SETS = OT_ALTERNATES.filter((f) => f.startsWith('ss'));

/**
 * OpenType panel (Window ▸ OpenType; Illustrator Ctrl/⌘+Alt+Shift+T):
 * Figure, Position, the eight feature toggles and the stylistic sets the
 * font has. A feature the font lacks is shown but cannot be switched on.
 */
export function OpenTypePanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  useFontLoads(s);
  const st = currentTextStyle(engine);
  if (!s || !st) return <div className="empty">{t('typography.selectText')}</div>;
  const face = s.res.fontFiles.face(st);
  const avail = face?.features() ?? new Set<string>();
  const has = (tag: string) => avail.has(tag) || (tag === 'liga' && avail.has('clig'));
  const on = new Set(st.features ?? []);
  const g = (f: () => void) => engine.guard(f);
  const fig = otFigure(st), pos = otPosition(st);
  const figures = (['default', ...Object.keys(OT_FIGURES)] as OTFigure[]).filter((k) => k === 'default' || k === fig || OT_FIGURES[k as keyof typeof OT_FIGURES].some(has));
  const positions = (['default', ...Object.keys(OT_POSITIONS)] as OTPosition[]).filter((k) => k === 'default' || k === pos || has(OT_POSITIONS[k as keyof typeof OT_POSITIONS]));
  const sets = SETS.filter((tag) => has(tag) || on.has(tag));
  return (
    <div className="opentype" data-testid="opentype-panel">
      <FontStatus s={s} st={st} />
      <Row>
        <Select label={t('ot.figure')} value={fig} onChange={(v) => g(() => setOTFigure(engine, v))} options={figures.map((k) => ({ value: k, label: t(`ot.figure.${k}`) }))} testId="ot-figure" />
        <Select label={t('ot.position')} value={pos} onChange={(v) => g(() => setOTPosition(engine, v))} options={positions.map((k) => ({ value: k, label: t(`ot.position.${k}`) }))} testId="ot-position" />
      </Row>
      <div className="seg ot-toggles" role="group" aria-label={t('ot.features')}>
        {TOGGLES.map(([tag, label]) => {
          const pressed = on.has(tag);
          const name = t(`ot.${tag}`);
          return (
            <button key={tag} type="button" className={pressed ? 'active' : ''} aria-pressed={pressed} aria-label={name} title={has(tag) ? name : `${name} — ${t('ot.notInFont')}`} disabled={!pressed && !has(tag)} data-testid={`ot-${tag}`} onClick={() => g(() => toggleOTFeature(engine, tag))}>
              {label}
            </button>
          );
        })}
      </div>
      {sets.length > 0 && (
        <>
          <div className="sub-title">{t('ot.sets')}</div>
          <div className="ot-sets">
            {sets.map((tag) => (
              <Check key={tag} label={t('ot.set', String(Number(tag.slice(2))))} checked={on.has(tag)} onChange={() => g(() => toggleOTFeature(engine, tag))} testId={`ot-${tag}`} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const MAX_CELLS = 240;

function GlyphCell({ face, id, label, testId, pressed, disabled, onClick }: { face: OTFace; id: number; label: string; testId: string; pressed?: boolean; disabled?: boolean; onClick: () => void }) {
  const adv = face.advance(id) || face.upm / 2;
  const asc = face.font.ascender || face.upm * 0.8, desc = face.font.descender || -face.upm * 0.2;
  const box = Math.max(asc - desc, adv);
  return (
    <button type="button" className={`glyph-cell${pressed ? ' active' : ''}`} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} data-testid={testId} onClick={onClick}>
      <svg viewBox={`${(adv - box) / 2} ${-asc - (box - (asc - desc)) / 2} ${box} ${box}`} aria-hidden="true">
        <path d={face.pathData(id)} />
      </svg>
    </button>
  );
}

const hex = (cp: number) => cp.toString(16).toUpperCase().padStart(4, '0');

/** which code point a search means: one character, or U+XXXX / XXXX */
function searchCodePoint(q: string): number | null {
  const s = q.trim();
  if (!s) return null;
  const m = /^(?:u\+|0x)?([0-9a-f]{4,6})$/i.exec(s);
  if (m) return parseInt(m[1], 16);
  const chars = [...s];
  return chars.length === 1 ? chars[0].codePointAt(0)! : null;
}

/**
 * Glyphs panel (Window ▸ Glyphs): the glyphs of the current font that have a
 * character (click to insert at the insertion point), or the alternates of
 * the selected character (click to use one). Only font files that can be
 * read are listed (bundled Inter, imported fonts).
 */
export function GlyphsPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  useFontLoads(s);
  const [show, setShow] = useState<'font' | 'alternates'>('font');
  const [query, setQuery] = useState('');
  const fallback = useMemo(() => createText('').runs[0].style, []);
  const st = currentTextStyle(engine) ?? fallback;
  const face = s?.res.fontFiles.face(st) ?? null;
  const all = useMemo(() => face?.encoded() ?? [], [face]);
  if (!s) return <div className="empty">{t('typography.selectText')}</div>;
  const g = (f: () => void) => engine.guard(f);
  const te = s.textEdit;
  const cp = searchCodePoint(query);
  const list = !query.trim() ? all : all.filter((x) => (cp !== null ? x.cp === cp : face?.font.glyphs.get(x.id)?.name?.toLowerCase().includes(query.trim().toLowerCase())));
  let alt: { ch: string; items: Array<{ tag: string; id: number }>; base: number } | null = null;
  if (face && te && te.start !== te.end) {
    const node = s.doc.nodes[te.nodeId];
    if (node?.type === 'text') {
      const plain = node.runs.map((r) => r.text).join('');
      const ch = plain.slice(Math.min(te.start, te.end), Math.max(te.start, te.end));
      if ([...ch].length === 1) alt = { ch, items: face.alternates(ch, OT_ALTERNATES), base: face.shape(ch, [], false)?.[0]?.id ?? 0 };
    }
  }
  const altOn = (st.features ?? []).find((f) => (OT_ALTERNATES as readonly string[]).includes(f));
  return (
    <div className="glyphs" data-testid="glyphs-panel">
      <FontStatus s={s} st={st} />
      <Select label={t('glyphs.show')} value={show} onChange={setShow} options={[{ value: 'font', label: t('glyphs.entireFont') }, { value: 'alternates', label: t('glyphs.alternates') }]} testId="glyphs-show" />
      {face && show === 'font' && (
        <>
          <label className="field">
            <span className="field-label">{t('glyphs.searchLabel')}</span>
            <input type="search" value={query} placeholder={t('glyphs.search')} onChange={(e) => setQuery(e.target.value)} data-testid="glyphs-search" />
          </label>
          <div className="small muted">{te ? t('glyphs.count', String(Math.min(list.length, MAX_CELLS)), String(list.length)) : t('glyphs.insertHint')}</div>
          <div className="glyph-grid" role="group" aria-label={t('panel.glyphs')}>
            {list.slice(0, MAX_CELLS).map((x) => {
              const ch = String.fromCodePoint(x.cp);
              return <GlyphCell key={`${x.id}-${x.cp}`} face={face} id={x.id} label={t('glyphs.insert', `${ch} U+${hex(x.cp)}`)} testId={`glyph-${hex(x.cp)}`} disabled={!te || s.readOnly} onClick={() => g(() => insertGlyph(engine, ch))} />;
            })}
          </div>
        </>
      )}
      {face && show === 'alternates' && (
        !alt ? (
          <div className="small muted">{t('glyphs.selectOne')}</div>
        ) : !alt.items.length ? (
          <div className="small muted" data-testid="glyphs-no-alternates">{t('glyphs.noAlternates')}</div>
        ) : (
          <div className="glyph-grid" role="group" aria-label={t('glyphs.alternates')}>
            <GlyphCell face={face} id={alt.base} label={t('glyphs.default')} testId="glyph-alt-default" pressed={!altOn} disabled={s.readOnly} onClick={() => g(() => applyAlternate(engine, null))} />
            {alt.items.map((x) => (
              <GlyphCell key={x.tag} face={face} id={x.id} label={t('glyphs.apply', t(x.tag.startsWith('ss') ? 'ot.set' : `ot.${x.tag}`, String(Number(x.tag.slice(2)))))} testId={`glyph-alt-${x.tag}`} pressed={altOn === x.tag} disabled={s.readOnly} onClick={() => g(() => applyAlternate(engine, x.tag as OTFeature))} />
            ))}
          </div>
        )
      )}
    </div>
  );
}
