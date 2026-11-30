export type Role = 'owner' | 'editor' | 'viewer';

export type BookSummary = {
  id: string;
  ownerId: string;
  title: string;
  subtitle: string | null;
  authorName: string | null;
  description: string | null;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  role: Role;
  ownerName?: string;
  wordCount?: number;
  chapterCount?: number;
};

export type SceneOutline = {
  id: string;
  title: string;
  synopsis: string;
  status: string;
  wordCount: number;
  version: number;
  povEntityId: string | null;
  fields: Record<string, Record<string, string>>;
  updatedAt: string;
};

export type ChapterOutline = { id: string; title: string; status: string; scenes: SceneOutline[] };

export type Scene = SceneOutline & { bookId: string; chapterId: string; contentMd: string; updatedByName: string | null };

export const STATUSES = [
  { value: 'idea', label: 'Idea' },
  { value: 'draft', label: 'Draft' },
  { value: 'revised', label: 'Revised' },
  { value: 'final', label: 'Final' },
];

export function countWords(md: string): number {
  if (!md) return 0;
  const text = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ');
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0;
}

export const fmt = (n: number) => n.toLocaleString();

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

// ---------------------------------------------------------------- Planning

export type FieldKind = 'text' | 'longtext' | 'number' | 'select';
export type FieldDef = { key: string; label: string; kind: FieldKind; group?: string; options?: string[]; help?: string };
export type EntityType = { id: string; key: string | null; name: string; icon: string; fields: FieldDef[]; position: number };
export type Entity = {
  id: string;
  typeId: string;
  name: string;
  aliases: string[];
  summary: string;
  fields: Record<string, string>;
  includeInAi: boolean;
  imageId: string | null;
  updatedAt: string;
};
export type LinkKind = 'entity' | 'scene' | 'chapter' | 'beat' | 'note' | 'event';
export type LinkRef = { kind: LinkKind; id: string; title: string; sub: string };
export type Link = { id: string; label: string; direction: 'in' | 'out'; other: LinkRef };

export type BeatDef = { key: string; title: string; description: string; pct?: number };
export type PlanTemplate =
  | { key: string; name: string; author?: string; summary: string; shape: 'beats'; beats: BeatDef[] }
  | { key: string; name: string; author?: string; summary: string; shape: 'steps'; steps: { key: string; title: string; description: string }[] }
  | { key: string; name: string; author?: string; summary: string; shape: 'scene_fields'; fields: FieldDef[] };
export type Beat = {
  id: string;
  key: string | null;
  title: string;
  description: string;
  notesMd: string;
  targetPct: number | null;
  position: number;
  links: (LinkRef & { linkId: string })[];
};
export type Plan = { id: string; templateKey: string; title: string; data: { steps?: Record<string, string> }; beats: Beat[] };

export type Plotline = { id: string; title: string; color: string; position: number };
export type TimelineEvent = { id: string; plotlineId: string; chapterId: string | null; title: string; notesMd: string; storyDate: string; position: number };
export type Note = { id: string; title: string; contentMd: string; tags: string[]; updatedAt: string; excerpt?: string };

export const PLOT_COLORS: Record<string, string> = {
  accent: 'var(--accent)',
  blue: '#3b82f6',
  green: '#16a34a',
  purple: '#8b5cf6',
  pink: '#db2777',
  amber: '#d97706',
  teal: '#0d9488',
  slate: '#64748b',
};

export const assetUrl = (id: string) => `/api/assets/${id}`;
