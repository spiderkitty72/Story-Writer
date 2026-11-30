import { sql } from 'drizzle-orm';
import { boolean, customType, index, integer, jsonb, pgTable, real, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    username: text('username').notNull(),
    email: text('email'),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['admin', 'user'] }).notNull().default('user'),
    disabled: boolean('disabled').notNull().default(false),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    /** AES-256-GCM encrypted base32 TOTP secret; null when 2FA is off. */
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    /** Last accepted TOTP time step, to block replay of the same code. */
    totpLastStep: integer('totp_last_step'),
    failedLogins: integer('failed_logins').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    theme: text('theme', { enum: ['system', 'light', 'dark'] }).notNull().default('system'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('users_username_lower_idx').on(sql`lower(${t.username})`),
    uniqueIndex('users_email_lower_idx').on(sql`lower(${t.email})`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    /** sha256 of the cookie token; the raw token is never stored. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [index('recovery_codes_user_idx').on(t.userId)],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    action: text('action').notNull(),
    /** Who did it (null for anonymous, e.g. failed login for unknown user). */
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    /** Who it was done to, when different from the actor. */
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'set null' }),
    ip: text('ip'),
    detail: jsonb('detail'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_created_idx').on(t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;

// ---------------------------------------------------------------- Books (phase 2)

export const books = pgTable(
  'books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    authorName: text('author_name'),
    description: text('description'),
    /** Free-form settings: word goals, enabled planning methods, export defaults. */
    settings: jsonb('settings').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('books_owner_idx').on(t.ownerId)],
);

export const bookMembers = pgTable(
  'book_members',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['editor', 'viewer'] }).notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('book_members_pk').on(t.bookId, t.userId), index('book_members_user_idx').on(t.userId)],
);

export const chapters = pgTable(
  'chapters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    position: integer('position').notNull(),
    status: text('status').notNull().default('draft'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chapters_book_idx').on(t.bookId, t.position)],
);

export const scenes = pgTable(
  'scenes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterId: uuid('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    position: integer('position').notNull(),
    contentMd: text('content_md').notNull().default(''),
    synopsis: text('synopsis').notNull().default(''),
    status: text('status').notNull().default('draft'),
    wordCount: integer('word_count').notNull().default(0),
    /** Bumped on every content save; clients send it back to detect edits made elsewhere. */
    version: integer('version').notNull().default(1),
    fields: jsonb('fields').notNull().default({}),
    /** Point-of-view character (a codex entry). */
    povEntityId: uuid('pov_entity_id').references((): AnyPgColumn => entities.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('scenes_chapter_idx').on(t.chapterId, t.position), index('scenes_book_idx').on(t.bookId)],
);

export const sceneRevisions = pgTable(
  'scene_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sceneId: uuid('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    contentMd: text('content_md').notNull(),
    wordCount: integer('word_count').notNull(),
    /** Why it was saved: auto, manual, before_restore, before_replace, conflict, import. */
    reason: text('reason').notNull().default('auto'),
    /** Groups the snapshots taken by one book-wide replace so it can be undone. */
    batchId: uuid('batch_id'),
    /** The scene's version when this snapshot was taken (used to undo a replace safely). */
    sceneVersion: integer('scene_version'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('scene_revisions_scene_idx').on(t.sceneId, t.createdAt), index('scene_revisions_batch_idx').on(t.batchId)],
);

// ---------------------------------------------------------------- Planning (Phase 3)

/** A kind of codex entry (Character, Location, ...). Every book gets editable copies of the defaults. */
export const entityTypes = pgTable(
  'entity_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** Built-in key (character, location, ...) or null for a custom type. */
    key: text('key'),
    name: text('name').notNull(),
    icon: text('icon').notNull().default('file'),
    /** FieldDef[]: { key, label, kind, group?, options?, help? } */
    fields: jsonb('fields').notNull().default([]),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('entity_types_book_idx').on(t.bookId, t.position)],
);

/** Codex entries: character sheets, places, items, lore. */
export const entities = pgTable(
  'entities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    summary: text('summary').notNull().default(''),
    fields: jsonb('fields').notNull().default({}),
    includeInAi: boolean('include_in_ai').notNull().default(true),
    imageId: uuid('image_id').references((): AnyPgColumn => assets.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('entities_book_idx').on(t.bookId), index('entities_type_idx').on(t.typeId)],
);

/**
 * Typed links between any two things in a book (entity, scene, chapter, beat, note, event).
 * Used for relationships ("sister of"), beats fulfilled by scenes, notes attached to scenes.
 * [[Wikilinks]] in prose are not stored here; they are read from the text.
 */
export const links = pgTable(
  'links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    fromKind: text('from_kind').notNull(),
    fromId: uuid('from_id').notNull(),
    toKind: text('to_kind').notNull(),
    toId: uuid('to_id').notNull(),
    label: text('label').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('links_pair_idx').on(t.fromKind, t.fromId, t.toKind, t.toId),
    index('links_from_idx').on(t.fromId),
    index('links_to_idx').on(t.toId),
    index('links_book_idx').on(t.bookId),
  ],
);

/** One planning method switched on for a book (Save the Cat, Snowflake, ...). */
export const plans = pgTable(
  'plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    templateKey: text('template_key').notNull(),
    title: text('title').notNull(),
    /** Step answers for step-shaped methods: { steps: { [key]: text } }. */
    data: jsonb('data').notNull().default({}),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('plans_book_idx').on(t.bookId, t.position)],
);

export const beats = pgTable(
  'beats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    key: text('key'),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    /** The method's guidance for this beat. */
    description: text('description').notNull().default(''),
    notesMd: text('notes_md').notNull().default(''),
    /** Where in the book this beat should land, 0-100. */
    targetPct: real('target_pct'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('beats_plan_idx').on(t.planId, t.position)],
);

/** Rows of the timeline grid. */
export const plotlines = pgTable(
  'plotlines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    color: text('color').notNull().default('accent'),
    position: integer('position').notNull(),
  },
  (t) => [index('plotlines_book_idx').on(t.bookId, t.position)],
);

/** Cards on the timeline grid: a plotline row, optionally placed in a chapter column. */
export const timelineEvents = pgTable(
  'timeline_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    plotlineId: uuid('plotline_id')
      .notNull()
      .references(() => plotlines.id, { onDelete: 'cascade' }),
    chapterId: uuid('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    notesMd: text('notes_md').notNull().default(''),
    /** Free text so any calendar works ("Year 3, spring", "1888-04-02"). */
    storyDate: text('story_date').notNull().default(''),
    position: integer('position').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('timeline_events_book_idx').on(t.bookId)],
);

/** Free-form research notes. */
export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    contentMd: text('content_md').notNull().default(''),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('notes_book_idx').on(t.bookId)],
);

/** Uploaded images (codex portraits). Stored in Postgres so backups and restores stay one step. */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('assets_book_idx').on(t.bookId)],
);

export type Book = typeof books.$inferSelect;
export type Chapter = typeof chapters.$inferSelect;
export type Scene = typeof scenes.$inferSelect;
export type EntityType = typeof entityTypes.$inferSelect;
export type Entity = typeof entities.$inferSelect;
export type Plan = typeof plans.$inferSelect;
export type Beat = typeof beats.$inferSelect;
