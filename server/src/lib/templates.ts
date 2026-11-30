/**
 * Built-in codex entry types and planning methods. Every planning method reduces to one of three
 * shapes: an ordered list of beats, a set of step answers, or fields filled in on each scene.
 */

export type FieldKind = 'text' | 'longtext' | 'number' | 'select';
export type FieldDef = { key: string; label: string; kind: FieldKind; group?: string; options?: string[]; help?: string };

export type EntityTypeDef = { key: string; name: string; icon: string; fields: FieldDef[] };

const long = (key: string, label: string, group?: string, help?: string): FieldDef => ({ key, label, kind: 'longtext', group, help });
const short = (key: string, label: string, group?: string, help?: string): FieldDef => ({ key, label, kind: 'text', group, help });

const INTERVIEW = [
  'What do you want more than anything?',
  'What are you most afraid of?',
  'What is your earliest memory?',
  'Who do you trust, and who have you lost?',
  'What secret are you keeping?',
  'What would you never do, and what would make you do it?',
  'How do others see you, and how do you see yourself?',
  'What does a perfect day look like for you?',
].map((q, i) => long(`interview_${i + 1}`, q, 'Interview'));

export const ENTITY_TYPES: EntityTypeDef[] = [
  {
    key: 'character',
    name: 'Character',
    icon: 'user',
    fields: [
      { key: 'role', label: 'Role', kind: 'select', group: 'Basics', options: ['Protagonist', 'Antagonist', 'Deuteragonist', 'Love interest', 'Mentor', 'Supporting', 'Minor'] },
      short('age', 'Age', 'Basics'),
      short('occupation', 'Occupation', 'Basics'),
      long('appearance', 'Appearance', 'Basics'),
      long('personality', 'Personality', 'Inner life'),
      long('goal', 'Goal', 'Inner life', 'What they want in this story.'),
      long('motivation', 'Motivation', 'Inner life', 'Why they want it.'),
      long('flaw', 'Flaw', 'Inner life', 'What stands in their own way.'),
      long('arc', 'Arc', 'Inner life', 'How they change from beginning to end.'),
      long('backstory', 'Backstory', 'History'),
      long('voice', 'Voice and speech', 'Voice', 'Phrases, rhythm, vocabulary.'),
      ...INTERVIEW,
    ],
  },
  {
    key: 'location',
    name: 'Location',
    icon: 'map-pin',
    fields: [
      short('kind', 'Kind of place'),
      long('description', 'Description'),
      long('senses', 'Sights, sounds and smells'),
      long('history', 'History'),
      long('significance', 'Why it matters to the story'),
    ],
  },
  {
    key: 'item',
    name: 'Item',
    icon: 'gem',
    fields: [long('description', 'Description'), short('owner', 'Owner'), long('origin', 'Origin'), long('significance', 'Powers or significance')],
  },
  {
    key: 'faction',
    name: 'Faction',
    icon: 'shield',
    fields: [
      long('purpose', 'Purpose'),
      short('leader', 'Leader'),
      long('members', 'Members'),
      long('resources', 'Resources'),
      long('beliefs', 'Beliefs'),
      long('history', 'History'),
    ],
  },
  {
    key: 'culture',
    name: 'Culture',
    icon: 'landmark',
    fields: [long('values', 'Values'), long('customs', 'Customs'), short('language', 'Language'), long('religion', 'Religion'), long('daily', 'Food, dress and daily life')],
  },
  {
    key: 'system',
    name: 'Magic or tech',
    icon: 'sparkles',
    fields: [long('rules', 'Rules'), long('source', 'Source'), long('costs', 'Costs and limits'), long('users', 'Who can use it'), long('history', 'History')],
  },
  {
    key: 'lore',
    name: 'Lore or event',
    icon: 'scroll',
    fields: [short('when', 'When'), long('what', 'What happened'), long('who', 'Who was involved'), long('consequences', 'Consequences')],
  },
];

// ---------------------------------------------------------------- Planning methods

export type BeatDef = { key: string; title: string; description: string; pct?: number };
export type StepDef = { key: string; title: string; description: string };
export type PlanTemplate =
  | { key: string; name: string; author?: string; summary: string; shape: 'beats'; beats: BeatDef[] }
  | { key: string; name: string; author?: string; summary: string; shape: 'steps'; steps: StepDef[] }
  | { key: string; name: string; author?: string; summary: string; shape: 'scene_fields'; fields: FieldDef[] };

const b = (key: string, title: string, pct: number | undefined, description: string): BeatDef => ({ key, title, pct, description });

export const PLAN_TEMPLATES: PlanTemplate[] = [
  {
    key: 'save-the-cat',
    name: 'Save the Cat',
    author: 'Blake Snyder',
    summary: '15 beats with target positions, popular for commercial fiction.',
    shape: 'beats',
    beats: [
      b('opening-image', 'Opening Image', 1, 'A snapshot of the hero and their world before the story changes them.'),
      b('theme-stated', 'Theme Stated', 5, 'Someone hints at the lesson the hero will need to learn.'),
      b('setup', 'Set-Up', 5, 'The hero’s everyday life, flaws and what is missing.'),
      b('catalyst', 'Catalyst', 10, 'The event that knocks the hero’s world off course.'),
      b('debate', 'Debate', 15, 'The hero hesitates: should they go?'),
      b('break-into-two', 'Break into Two', 20, 'The hero chooses to act and enters a new world.'),
      b('b-story', 'B Story', 22, 'A new relationship that carries the theme.'),
      b('fun-and-games', 'Fun and Games', 30, 'The promise of the premise: the hero explores the new world.'),
      b('midpoint', 'Midpoint', 50, 'A false victory or false defeat raises the stakes.'),
      b('bad-guys-close-in', 'Bad Guys Close In', 62, 'Outside pressure and inner doubts tighten.'),
      b('all-is-lost', 'All Is Lost', 75, 'The lowest point; often a death, literal or symbolic.'),
      b('dark-night', 'Dark Night of the Soul', 78, 'The hero wallows, then finds the truth they needed.'),
      b('break-into-three', 'Break into Three', 80, 'Armed with the lesson, the hero finds the solution.'),
      b('finale', 'Finale', 90, 'The hero proves they have changed and wins (or loses well).'),
      b('final-image', 'Final Image', 99, 'A mirror of the opening image showing how much changed.'),
    ],
  },
  {
    key: 'three-act',
    name: 'Three-Act Structure',
    summary: 'Setup, confrontation and resolution, split by two turning points.',
    shape: 'beats',
    beats: [
      b('setup', 'Act 1: Setup', 0, 'Introduce the hero, their world and what they want.'),
      b('inciting', 'Inciting Incident', 12, 'Something disrupts the status quo.'),
      b('plot-point-1', 'Plot Point 1', 25, 'The hero commits; the story turns into Act 2.'),
      b('rising', 'Act 2: Rising Action', 37, 'Obstacles grow; allies and enemies take shape.'),
      b('midpoint', 'Midpoint', 50, 'A reversal that changes the hero’s approach.'),
      b('plot-point-2', 'Plot Point 2', 75, 'A crisis that forces the final confrontation.'),
      b('climax', 'Act 3: Climax', 90, 'The central conflict comes to a head.'),
      b('resolution', 'Resolution', 98, 'The new normal after the climax.'),
    ],
  },
  {
    key: 'heros-journey',
    name: 'Hero’s Journey',
    author: 'Joseph Campbell / Christopher Vogler',
    summary: '12 stages of the mythic adventure.',
    shape: 'beats',
    beats: [
      b('ordinary-world', 'The Ordinary World', 0, 'The hero at home, before the adventure.'),
      b('call', 'Call to Adventure', 8, 'A problem or opportunity appears.'),
      b('refusal', 'Refusal of the Call', 12, 'Fear or duty holds the hero back.'),
      b('mentor', 'Meeting the Mentor', 17, 'Someone gives advice, training or a gift.'),
      b('threshold', 'Crossing the Threshold', 25, 'The hero leaves the known world.'),
      b('tests', 'Tests, Allies, Enemies', 35, 'The hero learns the rules of the new world.'),
      b('approach', 'Approach to the Inmost Cave', 45, 'Preparing for the central ordeal.'),
      b('ordeal', 'The Ordeal', 55, 'The hero faces their greatest fear so far.'),
      b('reward', 'Reward', 65, 'The hero gains the prize, knowledge or power.'),
      b('road-back', 'The Road Back', 75, 'Consequences chase the hero home.'),
      b('resurrection', 'Resurrection', 90, 'A final test where everything is at stake.'),
      b('elixir', 'Return with the Elixir', 98, 'The hero returns changed, bringing something back.'),
    ],
  },
  {
    key: 'seven-point',
    name: 'Seven-Point Story Structure',
    author: 'Dan Wells',
    summary: 'Seven beats, best planned from the resolution backwards.',
    shape: 'beats',
    beats: [
      b('hook', 'Hook', 0, 'The hero’s starting state, the opposite of the resolution.'),
      b('plot-turn-1', 'Plot Turn 1', 15, 'The call to adventure: something changes.'),
      b('pinch-1', 'Pinch 1', 30, 'Pressure from the antagonist forces action.'),
      b('midpoint', 'Midpoint', 50, 'The hero moves from reacting to acting.'),
      b('pinch-2', 'Pinch 2', 65, 'Things go wrong; the hero loses something.'),
      b('plot-turn-2', 'Plot Turn 2', 80, 'The hero finds the last piece they need.'),
      b('resolution', 'Resolution', 98, 'The climax and the hero’s final state.'),
    ],
  },
  {
    key: 'story-circle',
    name: 'Story Circle',
    author: 'Dan Harmon',
    summary: 'Eight steps around a circle of need and change.',
    shape: 'beats',
    beats: [
      b('you', '1. You', 0, 'A character in a zone of comfort.'),
      b('need', '2. Need', 12, 'But they want something.'),
      b('go', '3. Go', 25, 'They enter an unfamiliar situation.'),
      b('search', '4. Search', 37, 'They adapt to it.'),
      b('find', '5. Find', 50, 'They get what they wanted.'),
      b('take', '6. Take', 62, 'They pay a heavy price for it.'),
      b('return', '7. Return', 75, 'They return to their familiar situation.'),
      b('change', '8. Change', 90, 'Having changed.'),
    ],
  },
  {
    key: 'fichtean',
    name: 'Fichtean Curve',
    summary: 'A run of rising crises up to the climax. Add as many crises as you need.',
    shape: 'beats',
    beats: [
      b('inciting', 'Inciting Incident', 3, 'Start in the action; backstory comes later.'),
      b('crisis-1', 'Crisis 1', 20, 'The first obstacle; the hero struggles.'),
      b('crisis-2', 'Crisis 2', 40, 'Stakes rise.'),
      b('crisis-3', 'Crisis 3', 60, 'Stakes rise again.'),
      b('crisis-4', 'Crisis 4', 75, 'The worst yet.'),
      b('climax', 'Climax', 88, 'The peak of tension.'),
      b('falling', 'Falling Action', 96, 'Brief wind-down after the climax.'),
    ],
  },
  {
    key: 'kishotenketsu',
    name: 'Kishōtenketsu',
    summary: 'Four acts built on a twist rather than conflict.',
    shape: 'beats',
    beats: [
      b('ki', 'Ki: Introduction', 0, 'Introduce the characters and setting.'),
      b('sho', 'Shō: Development', 25, 'Develop them; nothing major changes yet.'),
      b('ten', 'Ten: Twist', 50, 'An unexpected turn that recontextualizes everything.'),
      b('ketsu', 'Ketsu: Reconciliation', 75, 'Bring the pieces together in a new harmony.'),
    ],
  },
  {
    key: 'freytag',
    name: 'Freytag’s Pyramid',
    author: 'Gustav Freytag',
    summary: 'Five dramatic stages, classic for tragedy.',
    shape: 'beats',
    beats: [
      b('exposition', 'Exposition', 0, 'Background, setting and characters.'),
      b('rising', 'Rising Action', 20, 'Complications build toward the climax.'),
      b('climax', 'Climax', 50, 'The turning point of the hero’s fortune.'),
      b('falling', 'Falling Action', 70, 'Consequences unfold.'),
      b('denouement', 'Dénouement', 90, 'The final outcome and release of tension.'),
    ],
  },
  {
    key: 'snowflake',
    name: 'Snowflake Method',
    author: 'Randy Ingermanson',
    summary: 'Ten steps that grow a one-line premise into a full scene list.',
    shape: 'steps',
    steps: [
      { key: 'sentence', title: '1. One-sentence summary', description: 'Your whole story in one sentence of about 15 words.' },
      { key: 'paragraph', title: '2. One-paragraph summary', description: 'Expand it into five sentences: setup, three disasters and the ending.' },
      { key: 'characters', title: '3. Character summaries', description: 'For each main character: name, storyline in one sentence, motivation, goal, conflict, epiphany.' },
      { key: 'page', title: '4. One-page synopsis', description: 'Expand each sentence of the paragraph into its own paragraph.' },
      { key: 'character-synopses', title: '5. Character synopses', description: 'A page for each main character telling the story from their point of view.' },
      { key: 'four-page', title: '6. Four-page synopsis', description: 'Expand each paragraph of the one-page synopsis into a page.' },
      { key: 'charts', title: '7. Character charts', description: 'Full character sheets. Use the Codex for these and note anything extra here.' },
      { key: 'scene-list', title: '8. Scene list', description: 'One line per scene: who has the point of view and what happens.' },
      { key: 'scene-narrative', title: '9. Scene narratives', description: 'Optional: a paragraph or two describing each scene.' },
      { key: 'draft', title: '10. First draft', description: 'Write it. Track anything you learn here as you go.' },
    ],
  },
  {
    key: 'scene-sequel',
    name: 'Scene and Sequel',
    author: 'Dwight Swain',
    summary: 'Fill in goal, conflict and disaster (scene), then reaction, dilemma and decision (sequel) for each scene.',
    shape: 'scene_fields',
    fields: [
      long('goal', 'Goal', 'Scene', 'What the point-of-view character wants in this scene.'),
      long('conflict', 'Conflict', 'Scene', 'What stops them getting it.'),
      long('disaster', 'Disaster', 'Scene', 'How it goes wrong.'),
      long('reaction', 'Reaction', 'Sequel', 'Their emotional response.'),
      long('dilemma', 'Dilemma', 'Sequel', 'The bad options they are left with.'),
      long('decision', 'Decision', 'Sequel', 'What they choose, which sets the next goal.'),
    ],
  },
];

export const templateByKey = (key: string) => PLAN_TEMPLATES.find((t) => t.key === key);
