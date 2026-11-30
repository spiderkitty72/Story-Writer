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
