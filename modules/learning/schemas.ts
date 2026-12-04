/**
 * API-Vertrag des Moduls `learning` (Lernpfade): Gruppe → Einheiten → Lernpfade → Aufgaben.
 * Rein (Zod + Typen), Client und Server. Musterlösungen (`TaskData`) sehen nur Leitungen –
 * Lernende bekommen `LearnerContent` und Ergebnisse (`AnswerResult`), nie die Lösung.
 */
import { z } from 'zod';

export const MODULE_ID = 'learning';
export const BASE = `/modules/${MODULE_ID}`;

export const PERM = {
	/** Inhalte der Gruppen, die das Konto leitet */
	contentWrite: 'learning.content.write',
	/** Inhalte aller Gruppen (zusätzlich zu `write`) */
	contentAll: 'learning.content.all',
	/** Veröffentlichte Pfade der Gruppen verknüpfter Mitglieder bearbeiten */
	pathLearn: 'learning.path.learn'
} as const;

export const MAX_TITLE = 120;
export const MAX_DESCRIPTION = 2000;
export const MAX_PROMPT = 50_000;
export const MAX_ANSWER = 500;
export const MAX_ANSWERS = 20;
export const MAX_CLOZE_TEXT = 5000;
export const MAX_GAPS = 30;
export const MIN_PAIRS = 2;
export const MAX_PAIRS = 12;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;
export const MAX_STATEMENTS = 20;
export const MIN_ORDER_ITEMS = 2;
export const MAX_ORDER_ITEMS = 12;
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 6;
export const MAX_CATEGORY_ITEMS = 24;
/** Obergrenze für Schlüssel in Antworten (größte Item-Liste) */
const MAX_ANSWER_KEYS = MAX_CATEGORY_ITEMS;
export const MAX_UNITS = 100;
export const MAX_PATHS = 100;
export const MAX_TASKS = 100;
export const MAX_PATH_IMAGES = 200;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const IMAGE_CONTENT_TYPES = [
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/avif',
	'image/gif'
] as const;
export const IMAGE_VARIANTS = ['thumb', 'web'] as const;
export type ImageVariant = (typeof IMAGE_VARIANTS)[number];

export const TASK_TYPES = [
	'info',
	'text',
	'cloze',
	'math',
	'choice',
	'truefalse',
	'match',
	'order',
	'categorize'
] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export const TASK_TYPE_LABELS: Record<TaskType, string> = {
	info: 'Info (Text/Bild)',
	text: 'Textaufgabe',
	cloze: 'Lückentext',
	math: 'Rechen-/Schätzaufgabe',
	choice: 'Multiple Choice',
	truefalse: 'Wahr / Falsch',
	match: 'Paare zuordnen',
	order: 'Reihenfolge',
	categorize: 'Kategorien zuordnen'
};

/** URL eines Pfad-Bildes (Leitung und Lernende; Server prüft den Zugriff) */
export const imageUrl = (imageId: string, variant: ImageVariant = 'web') =>
	`/api/v1${BASE}/images/${imageId}/${variant}`;

// ---------------------------------------------------------------------------
// Bausteine
// ---------------------------------------------------------------------------

const uuid = z.string().uuid('Ungültige ID');
export const idParams = z.object({ id: uuid });
export const groupParams = z.object({ groupId: z.string().min(1).max(100) });
export const imageParams = z.object({ id: uuid, variant: z.enum(IMAGE_VARIANTS) });
export const orderInput = z.object({ ids: z.array(uuid).max(MAX_TASKS) });

const title = z
	.string()
	.trim()
	.min(1, 'Titel fehlt')
	.max(MAX_TITLE, `Höchstens ${MAX_TITLE} Zeichen`);
const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max, `Höchstens ${max} Zeichen`)
		.nullish()
		.transform((v) => (v ? v : null));

export const unitInput = z.object({ title, description: optionalText(MAX_DESCRIPTION) });
export type UnitInput = z.infer<typeof unitInput>;

export const pathInput = z.object({
	title,
	description: optionalText(MAX_DESCRIPTION),
	published: z.boolean().optional()
});
export type PathInput = z.infer<typeof pathInput>;

// ---------------------------------------------------------------------------
// Aufgaben (Eingabe der Leitung = Musterlösung)
// ---------------------------------------------------------------------------

const answerText = z.string().trim().min(1, 'Antwort fehlt').max(MAX_ANSWER);

/** Element einer Zuordnung: Text oder Bild (ID aus `POST /paths/:id/images`) */
export const matchItem = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('text'), text: answerText }),
	z.object({ kind: z.literal('image'), imageId: uuid.transform((s) => s.toLowerCase()) })
]);
export type MatchItem = z.infer<typeof matchItem>;

const promptHtml = z.string().max(MAX_PROMPT).default('');

export const taskInput = z.discriminatedUnion('type', [
	/** Nur Text/Bilder ohne Aufgabe (zählt nach „Weiter“ als erledigt) */
	z.object({ type: z.literal('info'), promptHtml }),
	/** Freitext, richtig wenn (normalisiert) gleich einer der erlaubten Antworten */
	z.object({
		type: z.literal('text'),
		promptHtml,
		answers: z.array(answerText).min(1, 'Mindestens eine Antwort').max(MAX_ANSWERS)
	}),
	/** Lückentext: `Die Hauptstadt ist [[Berlin]]. Ein [[Knoten|Stek]] hält.` – `|` trennt erlaubte Antworten */
	z.object({
		type: z.literal('cloze'),
		promptHtml,
		text: z
			.string()
			.trim()
			.min(1, 'Text fehlt')
			.max(MAX_CLOZE_TEXT)
			.refine((t) => {
				const n = parseCloze(t).gaps.length;
				return n >= 1 && n <= MAX_GAPS;
			}, `Mindestens eine Lücke [[…]], höchstens ${MAX_GAPS}`)
	}),
	/** Zahl mit Toleranz (z. B. 0.01) und optionaler Einheit */
	z.object({
		type: z.literal('math'),
		promptHtml,
		value: z.number().finite(),
		tolerance: z.number().finite().min(0).max(1e9).default(0),
		unit: optionalText(20)
	}),
	/** Paare zuordnen (Bild↔Text, Text↔Text, Bild↔Bild); Lernende sehen rechts gemischt */
	z.object({
		type: z.literal('match'),
		promptHtml,
		pairs: z
			.array(z.object({ left: matchItem, right: matchItem }))
			.min(MIN_PAIRS, `Mindestens ${MIN_PAIRS} Paare`)
			.max(MAX_PAIRS, `Höchstens ${MAX_PAIRS} Paare`)
	}),
	/** Multiple Choice: `multiple = false` → genau eine richtige Option */
	z
		.object({
			type: z.literal('choice'),
			promptHtml,
			multiple: z.boolean().default(false),
			options: z
				.array(z.object({ item: matchItem, correct: z.boolean() }))
				.min(MIN_OPTIONS, `Mindestens ${MIN_OPTIONS} Antworten`)
				.max(MAX_OPTIONS, `Höchstens ${MAX_OPTIONS} Antworten`)
		})
		.refine(
			(t) => {
				const n = t.options.filter((o) => o.correct).length;
				return t.multiple ? n >= 1 : n === 1;
			},
			{
				message: 'Einfachauswahl: genau eine richtige Antwort; Mehrfachauswahl: mindestens eine',
				path: ['options']
			}
		),
	/** Aussagen als wahr/falsch einordnen */
	z.object({
		type: z.literal('truefalse'),
		promptHtml,
		statements: z
			.array(z.object({ text: answerText, true: z.boolean() }))
			.min(1, 'Mindestens eine Aussage')
			.max(MAX_STATEMENTS, `Höchstens ${MAX_STATEMENTS} Aussagen`)
	}),
	/** Elemente in der richtigen Reihenfolge (so eingegeben); Lernende sehen sie gemischt */
	z.object({
		type: z.literal('order'),
		promptHtml,
		items: z
			.array(matchItem)
			.min(MIN_ORDER_ITEMS, `Mindestens ${MIN_ORDER_ITEMS} Elemente`)
			.max(MAX_ORDER_ITEMS, `Höchstens ${MAX_ORDER_ITEMS} Elemente`)
	}),
	/** Elemente in Kategorien sortieren */
	z.object({
		type: z.literal('categorize'),
		promptHtml,
		categories: z
			.array(
				z.object({
					name: z.string().trim().min(1, 'Name der Kategorie fehlt').max(MAX_TITLE),
					items: z.array(matchItem).max(MAX_CATEGORY_ITEMS)
				})
			)
			.min(MIN_CATEGORIES, `Mindestens ${MIN_CATEGORIES} Kategorien`)
			.max(MAX_CATEGORIES, `Höchstens ${MAX_CATEGORIES} Kategorien`)
			.refine((cs) => {
				const n = cs.reduce((sum, c) => sum + c.items.length, 0);
				return n >= 2 && n <= MAX_CATEGORY_ITEMS;
			}, `Insgesamt 2 bis ${MAX_CATEGORY_ITEMS} Elemente`)
	})
]);
export type TaskInput = z.infer<typeof taskInput>;
/** Bearbeitungsdaten einer Aufgabe inkl. Lösung (= `TaskInput`) */
export type TaskData = TaskInput;

// ---------------------------------------------------------------------------
// Sicht der Lernenden (ohne Lösung)
// ---------------------------------------------------------------------------

export interface MatchSlot {
	/** neutrale ID (verrät nichts über das Paar) */
	id: string;
	item: MatchItem;
}

export type LearnerContent =
	| { type: 'info' }
	| { type: 'text' }
	/** Textstücke zwischen den Lücken: `parts.length = Lücken + 1` */
	| { type: 'cloze'; parts: string[] }
	| { type: 'math'; unit: string | null }
	/** `right` ist gemischt */
	| { type: 'match'; left: MatchSlot[]; right: MatchSlot[] }
	/** Optionen in der Reihenfolge der Leitung */
	| { type: 'choice'; multiple: boolean; options: MatchSlot[] }
	| { type: 'truefalse'; statements: { id: string; text: string }[] }
	/** gemischt */
	| { type: 'order'; items: MatchSlot[] }
	/** `items` gemischt */
	| { type: 'categorize'; categories: { id: string; name: string }[]; items: MatchSlot[] };

const slotId = z.string().max(64);
const answerKeys = <T extends z.ZodTypeAny>(value: T) =>
	z
		.record(slotId, value)
		.refine((r) => Object.keys(r).length <= MAX_ANSWER_KEYS, 'Zu viele Einträge');

export const answerInput = z.discriminatedUnion('type', [
	/** „Gelesen“ */
	z.object({ type: z.literal('info') }),
	z.object({ type: z.literal('text'), text: z.string().max(MAX_ANSWER) }),
	z.object({ type: z.literal('cloze'), gaps: z.array(z.string().max(MAX_ANSWER)).max(MAX_GAPS) }),
	/** Komma oder Punkt als Dezimaltrenner */
	z.object({ type: z.literal('math'), value: z.string().trim().max(50) }),
	/** linke Slot-ID → rechte Slot-ID */
	z.object({
		type: z.literal('match'),
		pairs: answerKeys(slotId)
	}),
	z.object({ type: z.literal('choice'), selected: z.array(slotId).max(MAX_OPTIONS) }),
	/** Aussage-ID → wahr? */
	z.object({ type: z.literal('truefalse'), values: answerKeys(z.boolean()) }),
	/** Slot-IDs in der gewählten Reihenfolge */
	z.object({ type: z.literal('order'), order: z.array(slotId).max(MAX_ORDER_ITEMS) }),
	/** Item-ID → Kategorie-ID */
	z.object({ type: z.literal('categorize'), assign: answerKeys(slotId) })
]);
export type AnswerInput = z.infer<typeof answerInput>;

export const submitAnswerInput = z.object({
	memberId: z.string().min(1).max(100),
	answer: answerInput
});
export const learnPathQuery = z.object({ member: z.string().min(1).max(100) });

export interface AnswerResult {
	correct: boolean;
	/**
	 * je Lücke (cloze), linkem Slot (match), Option (choice), Aussage (truefalse), Position (order) bzw.
	 * Item in `content.items`-Reihenfolge (categorize); sonst ein Eintrag
	 */
	details: boolean[];
	tries: number;
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface GroupRef {
	id: string;
	name: string;
}

export interface PathSummary {
	id: string;
	unitId: string;
	title: string;
	description: string | null;
	position: number;
	published: boolean;
	taskCount: number;
}

export interface Unit {
	id: string;
	groupId: string;
	title: string;
	description: string | null;
	position: number;
	paths: PathSummary[];
}

/** Aufgabe in der Verwaltung (mit Lösung) */
export interface ManageTask {
	id: string;
	pathId: string;
	position: number;
	data: TaskData;
}

export interface ManagePath extends PathSummary {
	unitTitle: string;
	groupId: string;
	groupName: string;
	tasks: ManageTask[];
}

export interface PathProgress {
	path: { id: string; title: string; unitTitle: string; groupName: string };
	tasks: { id: string; position: number; type: TaskType }[];
	members: {
		id: string;
		name: string;
		/** Aufgaben-ID → Ergebnis (fehlt = offen) */
		results: Record<string, { correct: boolean; tries: number }>;
	}[];
}

export interface LearnOverview {
	members: {
		id: string;
		name: string;
		groups: {
			id: string;
			name: string;
			units: {
				id: string;
				title: string;
				description: string | null;
				paths: {
					id: string;
					title: string;
					description: string | null;
					taskCount: number;
					/** richtig gelöste Aufgaben */
					doneCount: number;
				}[];
			}[];
		}[];
	}[];
}

export interface LearnTask {
	id: string;
	position: number;
	promptHtml: string;
	content: LearnerContent;
	/** letzte Antwort des Mitglieds oder `null` */
	answer: { value: AnswerInput; correct: boolean; details: boolean[]; tries: number } | null;
}

export interface LearnPath {
	id: string;
	title: string;
	description: string | null;
	unitTitle: string;
	member: { id: string; name: string };
	tasks: LearnTask[];
}

/** Vorschau für die Leitung (auch Entwürfe): wie `LearnPath`, je Aufgabe die richtige Antwort für „Lösung zeigen“ */
export interface PreviewPath extends Omit<LearnPath, 'tasks'> {
	published: boolean;
	tasks: (LearnTask & { solution: AnswerInput })[];
}

/** `POST /preview/tasks/:id/answer` – prüft, speichert nichts */
export const previewAnswerInput = z.object({ answer: answerInput });

// ---------------------------------------------------------------------------
// Reine Helfer (Client + Server)
// ---------------------------------------------------------------------------

/** `[[a|b]]`-Lücken zerlegen: Textstücke + erlaubte Antworten je Lücke */
export function parseCloze(text: string): { parts: string[]; gaps: string[][] } {
	const parts: string[] = [];
	const gaps: string[][] = [];
	const re = /\[\[([^[\]]*)\]\]/g;
	let last = 0;
	for (const m of text.matchAll(re)) {
		const answers = m[1]!
			.split('|')
			.map((a) => a.trim())
			.filter(Boolean);
		if (!answers.length) continue; // leere Lücke `[[]]` bleibt Text
		parts.push(text.slice(last, m.index));
		gaps.push(answers);
		last = m.index + m[0].length;
	}
	parts.push(text.slice(last));
	return { parts, gaps };
}

/** Vergleichsform für Freitext: trim, Kleinbuchstaben, Leerraum zusammengefasst, Unicode-NFC */
export const normalizeAnswer = (s: string) =>
	s.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');

/** „3,5“ / „3.5“ / „ 1 000 “ → Zahl; sonst `null` */
export function parseNumber(s: string): number | null {
	const t = s.trim().replace(/\s/g, '').replace(',', '.');
	if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
	const n = Number(t);
	return Number.isFinite(n) ? n : null;
}
