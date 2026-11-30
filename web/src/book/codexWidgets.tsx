import { BookOpen, ExternalLink, File, Gem, Landmark, Link2, Link2Off, MapPin, PanelRight, Scroll, Shield, Sparkles, User, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, post } from '../api';
import { Select } from '../components/menu';
import { Alert, Button, cx, Field, Modal } from '../components/ui';
import type { NameHit } from '../lib/names';
import { assetUrl, type Entity, type EntityType } from '../lib/types';
import { useBook } from './context';

export const TYPE_ICONS: Record<string, LucideIcon> = {
  user: User,
  users: Users,
  'map-pin': MapPin,
  gem: Gem,
  shield: Shield,
  landmark: Landmark,
  sparkles: Sparkles,
  scroll: Scroll,
  book: BookOpen,
  file: File,
};
export const ICON_CHOICES = Object.keys(TYPE_ICONS);

export function TypeIcon({ icon, className }: { icon: string; className?: string }) {
  const I = TYPE_ICONS[icon] ?? File;
  return <I className={className ?? 'size-4'} />;
}

export function EntityAvatar({ entity, type, size = 'md' }: { entity: Entity; type?: EntityType; size?: 'sm' | 'md' | 'lg' }) {
  const box = size === 'sm' ? 'size-7 rounded-md' : size === 'lg' ? 'size-24 rounded-2xl' : 'size-10 rounded-lg';
  if (entity.imageId) return <img src={assetUrl(entity.imageId)} alt="" className={cx(box, 'shrink-0 object-cover')} />;
  return (
    <span className={cx(box, 'flex shrink-0 items-center justify-center bg-accent-soft text-accent')}>
      <TypeIcon icon={type?.icon ?? 'file'} className={size === 'lg' ? 'size-10' : size === 'sm' ? 'size-4' : 'size-5'} />
    </span>
  );
}

export const entityPath = (bookId: string, id: string) => `/books/${bookId}/plan/codex/${id}`;

/**
 * The menu shown when you right-click (or long-press / tap) a character's name while writing.
 * It jumps to their sheet, opens it beside the text, or turns the name into a [[link]].
 */
export function EntityMenu({
  hit,
  x,
  y,
  onClose,
  onPeek,
  onToggleLink,
  canEdit,
}: {
  hit: NameHit;
  x: number;
  y: number;
  onClose: () => void;
  onPeek: (e: Entity) => void;
  /** Turn a plain name into a [[link]], or a [[link]] back into plain text. */
  onToggleLink?: (hit: NameHit) => void;
  canEdit: boolean;
}) {
  const { book, types } = useBook();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const type = types.find((t) => t.id === hit.entity.typeId);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y + 4, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const down = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const item = (label: string, Icon: LucideIcon, fn: () => void) => (
    <button
      role="menuitem"
      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2"
      onClick={() => {
        fn();
        onClose();
      }}
    >
      <Icon className="size-4 text-muted" />
      {label}
    </button>
  );
  const first = hit.entity.name.split(/\s+/)[0];

  return (
    <div ref={ref} role="menu" style={pos} className="fixed z-50 w-72 rounded-xl border border-border bg-surface p-1.5 shadow-xl">
      <div className="flex gap-3 px-2.5 pt-1.5 pb-2.5">
        <EntityAvatar entity={hit.entity} type={type} />
        <div className="min-w-0">
          <div className="truncate font-medium">{hit.entity.name}</div>
          <div className="text-xs text-muted">{type?.name}</div>
          {hit.entity.summary && <p className="mt-1 line-clamp-3 text-xs text-muted">{hit.entity.summary}</p>}
        </div>
      </div>
      <div className="border-t border-border pt-1">
        {item(`Open ${first}’s sheet`, ExternalLink, () => navigate(entityPath(book.id, hit.entity.id)))}
        {item('Show beside the text', PanelRight, () => onPeek(hit.entity))}
        {canEdit && onToggleLink && !hit.link && item('Make this a [[link]]', Link2, () => onToggleLink(hit))}
        {canEdit && onToggleLink && hit.link && item('Remove the link, keep the text', Link2Off, () => onToggleLink(hit))}
      </div>
      <p className="px-3 pt-1 pb-1.5 text-[11px] text-muted [@media(pointer:coarse)]:hidden">Shift + right-click for the browser menu.</p>
    </div>
  );
}

/** Create a codex entry, optionally named from selected text. */
export function NewEntityModal({
  open,
  onClose,
  initialName = '',
  initialTypeId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  initialName?: string;
  initialTypeId?: string;
  onCreated: (e: Entity) => void;
}) {
  const { book, types, setEntity } = useBook();
  const [name, setName] = useState(initialName);
  const [typeId, setTypeId] = useState(initialTypeId ?? types[0]?.id ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName(initialName);
      setTypeId(initialTypeId ?? types[0]?.id ?? '');
      setError('');
    }
  }, [open, initialName, initialTypeId, types]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ entity: Entity }>(`/api/books/${book.id}/entities`, { typeId, name });
      setEntity(r.entity);
      onCreated(r.entity);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create it.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New codex entry">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={200} />
        <Select label="Type" value={typeId} onChange={(e) => setTypeId(e.target.value)} options={types.map((t) => ({ value: t.id, label: t.name }))} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!name.trim() || !typeId}>Create</Button>
        </div>
      </form>
    </Modal>
  );
}
