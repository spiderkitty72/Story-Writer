/**
 * Built-in AI actions. Users can add their own templates with the same {{placeholders}}.
 * Every result goes to a panel or a draft the writer chooses to accept; nothing overwrites prose on its own.
 */

export type PromptScope = 'selection' | 'scene' | 'chapter' | 'book' | 'entity' | 'plan';
export type PromptDef = {
  key: string;
  name: string;
  scope: PromptScope;
  description: string;
  system: string;
  template: string;
  /** 'json' replies are parsed on the server and shown as reviewable changes. */
  output: 'text' | 'json';
  /** Show an instruction box ("what tone?"); {{instruction}} is required when true. */
  askInstruction?: string;
  builtIn: true;
};

export const PLACEHOLDERS: { key: string; help: string }[] = [
  { key: 'selection', help: 'The text selected in the editor' },
  { key: 'before', help: 'The text just before the selection or cursor' },
  { key: 'after', help: 'The text just after the selection' },
  { key: 'scene', help: 'The whole current scene' },
  { key: 'scene_title', help: 'The current scene title' },
  { key: 'pov', help: 'The point-of-view character of the scene' },
  { key: 'beats', help: 'Beats linked to the scene, with your notes' },
  { key: 'chapter', help: 'The whole current chapter' },
  { key: 'chapter_title', help: 'The current chapter title' },
  { key: 'book_title', help: 'The book title' },
  { key: 'characters', help: 'Codex entries named in the text being worked on' },
  { key: 'codex', help: 'Every codex entry marked for AI' },
  { key: 'knowledge', help: 'Book and chapter summaries from the knowledge tree, or your context pack' },
  { key: 'previous', help: 'Summaries of the scenes before this one' },
  { key: 'entity', help: 'The codex entry being worked on (entry actions)' },
  { key: 'entity_fields', help: 'The fields that entry type has (entry actions)' },
  { key: 'mentions', help: 'Passages of prose that mention the entry (entry actions)' },
  { key: 'plan', help: 'The planning method being converted (plan actions)' },
  { key: 'target', help: 'The method to convert to, with its beats or steps (plan actions)' },
  { key: 'instruction', help: 'What you type in the instruction box' },
];

const NOVELIST = 'You are a skilled fiction editor helping a novelist with their own manuscript. Keep their voice, tense and point of view. Never add commentary unless asked.';
const PROSE_ONLY = 'Reply with only the new prose, no preamble, no quotation marks around it, no notes.';
const CONTEXT = `Book: {{book_title}}
{{knowledge}}

Characters and places that appear:
{{characters}}`;

const sel = (key: string, name: string, description: string, ask: string, extra?: string): PromptDef => ({
  key,
  name,
  scope: 'selection',
  description,
  system: `${NOVELIST} ${PROSE_ONLY}`,
  template: `${CONTEXT}

Text before the passage:
{{before}}

Passage:
{{selection}}

Text after the passage:
{{after}}

${ask}${extra ? `\n${extra}` : ''}`,
  output: 'text',
  builtIn: true,
});

export const BUILT_IN_PROMPTS: PromptDef[] = [
  sel('rewrite', 'Rewrite', 'A fresh version of the passage, same meaning.', 'Rewrite the passage so it reads better. Keep what happens the same.', '{{instruction}}'),
  sel('expand', 'Expand', 'Add detail, beats and texture.', 'Expand the passage to about twice its length with more sensory detail, interiority and small beats. Do not move the plot past where the passage ends.', '{{instruction}}'),
  sel('shorten', 'Shorten', 'Tighten to about half.', 'Tighten the passage to about half its length. Keep every plot point and the best lines.'),
  {
    ...sel('tone', 'Change tone', 'Rewrite in a tone you describe.', 'Rewrite the passage in this tone: {{instruction}}'),
    askInstruction: 'Which tone? For example: darker, wry, more urgent',
  },
  sel('grammar', 'Fix grammar', 'Spelling, grammar and punctuation only.', 'Correct spelling, grammar and punctuation in the passage. Change nothing else, including style and word choice.'),
  sel('vivid', 'Describe more vividly', 'Stronger images, show not tell.', 'Rewrite the passage with more vivid, concrete description. Show rather than tell. Keep the length similar.'),
  {
    key: 'continue',
    name: 'Continue writing',
    scope: 'scene',
    description: 'Write what comes next from the end of the scene, or from the cursor.',
    system: `${NOVELIST} ${PROSE_ONLY}`,
    template: `${CONTEXT}

What happened earlier:
{{previous}}

Beats for this scene:
{{beats}}

Scene "{{scene_title}}" so far:
{{before}}

Continue the scene from exactly where it stops, for about 300 to 500 words. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'draft-beats',
    name: 'Draft from beats',
    scope: 'scene',
    description: 'Write a first draft of the scene from its beats and synopsis.',
    system: `${NOVELIST} ${PROSE_ONLY}`,
    template: `${CONTEXT}

What happened earlier:
{{previous}}

Point of view: {{pov}}

Beats and notes for scene "{{scene_title}}":
{{beats}}

What is written so far (may be empty):
{{scene}}

Write a first draft of this scene that hits every beat in order. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'summarize-scene',
    name: 'Summarize scene',
    scope: 'scene',
    description: 'A short synopsis of the scene.',
    system: 'You summarize fiction accurately and briefly. Do not invent anything.',
    template: `Summarize this scene in 2 to 4 sentences: who, where, what happens, and what changes.

Scene "{{scene_title}}":
{{scene}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'critique-scene',
    name: 'Critique scene',
    scope: 'scene',
    description: 'Honest notes on pacing, tension, clarity and character.',
    system: 'You are a frank, constructive developmental editor. Use short headings and bullet points. Quote the text when you point at something.',
    template: `${CONTEXT}

Scene "{{scene_title}}":
{{scene}}

Give a critique of this scene: what works, then the three most important problems (pacing, tension, clarity, character, dialogue), each with a concrete suggestion. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'continuity',
    name: 'Check continuity',
    scope: 'scene',
    description: 'Compare the scene against the codex and earlier events.',
    system: 'You are a careful continuity editor. List only real contradictions, each with the line from the scene and the fact it contradicts. If there are none, say so.',
    template: `Codex:
{{codex}}

Story so far:
{{knowledge}}
{{previous}}

Scene "{{scene_title}}":
{{scene}}

List any place where this scene contradicts the codex or earlier events: names, ages, appearance, places, timeline, who knows what.`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'next-beats',
    name: 'Suggest next beats',
    scope: 'scene',
    description: 'Ideas for what could happen next.',
    system: 'You are a story consultant. Offer options, not a single answer. Use a numbered list.',
    template: `${CONTEXT}

What happened earlier:
{{previous}}

Scene "{{scene_title}}":
{{scene}}

Suggest five possible next beats that follow from this scene, each one or two sentences, ranging from expected to surprising. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'summarize-chapter',
    name: 'Summarize chapter',
    scope: 'chapter',
    description: 'A synopsis of the chapter.',
    system: 'You summarize fiction accurately and briefly. Do not invent anything.',
    template: `Summarize chapter "{{chapter_title}}" in one paragraph, then list its key events as bullets.

{{chapter}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'critique-chapter',
    name: 'Critique chapter',
    scope: 'chapter',
    description: 'Structure, pacing and character notes for the chapter.',
    system: 'You are a frank, constructive developmental editor. Use short headings and bullet points.',
    template: `${CONTEXT}

Chapter "{{chapter_title}}":
{{chapter}}

Critique this chapter's structure, pacing, scene order and character arcs. End with the three changes that would help most. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'plot-holes',
    name: 'Find plot holes',
    scope: 'book',
    description: 'Uses the knowledge tree to look for gaps and contradictions.',
    system: 'You are an experienced story editor. Be specific and cite chapters. Use a numbered list ordered by how much each problem matters.',
    template: `Book: {{book_title}}

{{knowledge}}

Codex:
{{codex}}

Find plot holes, unresolved threads, motivation gaps and contradictions in this book. For each, say where it shows up and one way to fix it.`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'arcs',
    name: 'Character arc report',
    scope: 'book',
    description: 'How each main character changes across the book.',
    system: 'You are an experienced story editor. Use a heading per character.',
    template: `Book: {{book_title}}

{{knowledge}}

Codex:
{{codex}}

For each main character, trace their arc chapter by chapter: what they want, what they believe, how that changes, and where the arc is thin or jumps. {{instruction}}`,
    output: 'text',
    builtIn: true,
  },
  {
    key: 'ask',
    name: 'Ask about the book',
    scope: 'book',
    description: 'Ask anything, with your context pack or knowledge tree as background.',
    system: 'You are a helpful writing partner who knows this book well. Answer from the material given; say when something is not in it.',
    template: `Book: {{book_title}}

{{knowledge}}

{{instruction}}`,
    output: 'text',
    askInstruction: 'Your question or request',
    builtIn: true,
  },
  {
    key: 'fill-sheet',
    name: 'Fill sheet from the prose',
    scope: 'entity',
    description: 'Reads passages that mention this entry and proposes field values.',
    system: 'You extract facts about one character, place or thing from a novel. Use only what the text states or clearly implies. Reply with JSON only.',
    template: `Entry: {{entity}}

Passages that mention it:
{{mentions}}

Fields:
{{entity_fields}}

Return a JSON object {"summary": string, "fields": {fieldKey: value}} with values for the fields the passages support. Leave out fields the text says nothing about. For select fields use one of the listed options.`,
    output: 'json',
    builtIn: true,
  },
  {
    key: 'interview',
    name: 'Answer interview questions',
    scope: 'entity',
    description: 'Answers the character interview in their own voice, based on the prose.',
    system: 'You speak as a fictional character answering interview questions, in their own voice, consistent with the story so far. Reply with JSON only.',
    template: `Character: {{entity}}

Passages that mention them:
{{mentions}}

Questions (field key: question):
{{entity_fields}}

Answer each question in the first person, two to five sentences each. Return JSON {"fields": {fieldKey: answer}}.`,
    output: 'json',
    builtIn: true,
  },
  {
    key: 'convert-plan',
    name: 'Convert to another method',
    scope: 'plan',
    description: 'Maps this plan onto another planning method as a draft.',
    system: 'You are a story structure expert. Map the material faithfully; do not invent plot that is not implied. Reply with JSON only.',
    template: `Book: {{book_title}}
{{knowledge}}

Source plan:
{{plan}}

Convert it to this method:
{{target}}

Return JSON {"items": [{"key": string, "notes": string}]} with one item per beat or step of the target method, using its keys. Notes say what happens at that point in this story. Use an empty string where the source has nothing for it.`,
    output: 'json',
    builtIn: true,
  },
];

export const promptByKey = (key: string) => BUILT_IN_PROMPTS.find((p) => p.key === key);

/** Replaces {{name}} placeholders. Unknown names are left as they are, so typos are visible in the preview. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k: string) => (k in values ? values[k]! : m));
}

export const usedPlaceholders = (...texts: string[]) => new Set(texts.flatMap((t) => [...t.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]!)));

/** A rough token count (about four characters per token in English). Shown as an estimate. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);
