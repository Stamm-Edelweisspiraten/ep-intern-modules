/** Lernen: Aufgaben aufbereiten und prüfen (rein) */
import { describe, expect, it } from 'vitest';
import { buildTask, grade, itemImageIds, solutionAnswer } from '$modules/learning/grading';
import { parseCloze, parseNumber, taskInput, type TaskInput } from '$modules/learning/schemas';

let n = 0;
const ids = () => `id${n++}`;
const built = (data: TaskInput) => buildTask(data, ids, () => 0);

describe('learning: Hilfsfunktionen', () => {
	it('parseCloze', () => {
		expect(parseCloze('A [[b|B ]] c [[]] d [[e]]')).toEqual({
			parts: ['A ', ' c [[]] d ', ''],
			gaps: [['b', 'B'], ['e']]
		});
	});
	it('parseNumber', () => {
		expect(parseNumber('3,5')).toBe(3.5);
		expect(parseNumber(' 1 000 ')).toBe(1000);
		expect(parseNumber('-.5')).toBe(-0.5);
		expect(parseNumber('abc')).toBeNull();
		expect(parseNumber('')).toBeNull();
		expect(parseNumber('1,2,3')).toBeNull();
	});
	it('Lückentext ohne Lücke wird abgelehnt', () => {
		expect(taskInput.safeParse({ type: 'cloze', text: 'ohne Lücke' }).success).toBe(false);
	});
});

describe('learning: grade', () => {
	it('text: normalisiert, mehrere erlaubte Antworten', () => {
		const t = built({ type: 'text', promptHtml: '', answers: ['Kreuzknoten', 'Weberknoten'] });
		expect(grade(t.solution, t.content, { type: 'text', text: '  weberKNOTEN ' }).correct).toBe(
			true
		);
		expect(grade(t.solution, t.content, { type: 'text', text: 'Stek' }).correct).toBe(false);
	});

	it('cloze: Ergebnis je Lücke, Inhalt ohne Lösung', () => {
		const t = built({
			type: 'cloze',
			promptHtml: '',
			text: 'Der [[Kompass|Kompaß]] zeigt nach [[Norden]].'
		});
		expect(t.content).toEqual({ type: 'cloze', parts: ['Der ', ' zeigt nach ', '.'] });
		expect(JSON.stringify(t.content)).not.toContain('Norden');
		const r = grade(t.solution, t.content, { type: 'cloze', gaps: ['kompaß', 'Süden'] });
		expect(r).toEqual({ correct: false, details: [true, false] });
		expect(
			grade(t.solution, t.content, { type: 'cloze', gaps: ['Kompass', 'norden'] }).correct
		).toBe(true);
	});

	it('math: Toleranz und Komma', () => {
		const t = built({ type: 'math', promptHtml: '', value: 0.3, tolerance: 0, unit: 'km' });
		expect(t.content).toEqual({ type: 'math', unit: 'km' });
		expect(grade(t.solution, t.content, { type: 'math', value: '0,3' }).correct).toBe(true);
		expect(grade(t.solution, t.content, { type: 'math', value: '0.31' }).correct).toBe(false);
		expect(grade(t.solution, t.content, { type: 'math', value: 'x' }).correct).toBe(false);
	});

	it('match: neutrale IDs, Ergebnis je linkem Slot', () => {
		const img = '00000000-0000-4000-8000-000000000001';
		const t = built({
			type: 'match',
			promptHtml: '',
			pairs: [
				{ left: { kind: 'image', imageId: img }, right: { kind: 'text', text: 'Zelt' } },
				{ left: { kind: 'text', text: 'Feuer' }, right: { kind: 'text', text: 'Holz' } }
			]
		});
		if (t.content.type !== 'match') throw new Error('Typ');
		const [l0, l1] = t.content.left;
		const key = t.solution.key!;
		expect(
			grade(t.solution, t.content, {
				type: 'match',
				pairs: { [l0!.id]: key[l0!.id]!, [l1!.id]: key[l1!.id]! }
			}).correct
		).toBe(true);
		const swapped = { [l0!.id]: key[l1!.id]!, [l1!.id]: key[l0!.id]! };
		expect(grade(t.solution, t.content, { type: 'match', pairs: swapped })).toEqual({
			correct: false,
			details: [false, false]
		});
		expect(grade(t.solution, t.content, { type: 'match', pairs: {} }).correct).toBe(false);
	});

	it('falscher Antworttyp ist falsch', () => {
		const t = built({ type: 'text', promptHtml: '', answers: ['a'] });
		expect(grade(t.solution, t.content, { type: 'math', value: '1' }).correct).toBe(false);
	});
});

describe('learning: neue Typen und Lösung', () => {
	const img = '00000000-0000-4000-8000-000000000002';
	const t = (text: string) => ({ kind: 'text' as const, text });
	const all: TaskInput[] = [
		{ type: 'info', promptHtml: '<p>Hallo</p>' },
		{ type: 'text', promptHtml: '', answers: ['a'] },
		{ type: 'cloze', promptHtml: '', text: 'x [[y|z]] [[w]]' },
		{ type: 'math', promptHtml: '', value: 2.5, tolerance: 0, unit: null },
		{
			type: 'match',
			promptHtml: '',
			pairs: [
				{ left: t('a'), right: t('b') },
				{ left: t('c'), right: t('d') }
			]
		},
		{
			type: 'choice',
			promptHtml: '',
			multiple: true,
			options: [
				{ item: t('ja'), correct: true },
				{ item: { kind: 'image', imageId: img }, correct: true },
				{ item: t('nein'), correct: false }
			]
		},
		{
			type: 'truefalse',
			promptHtml: '',
			statements: [
				{ text: 'A', true: true },
				{ text: 'B', true: false }
			]
		},
		{ type: 'order', promptHtml: '', items: [t('1'), t('2'), t('3')] },
		{
			type: 'categorize',
			promptHtml: '',
			categories: [
				{ name: 'essbar', items: [t('Apfel'), t('Brot')] },
				{ name: 'giftig', items: [t('Fliegenpilz')] }
			]
		}
	];

	it.each(all.map((d) => [d.type, d] as const))('%s: Lösung ist richtig', (_type, data) => {
		const b = buildTask(data, ids, Math.random);
		expect(grade(b.solution, b.content, solutionAnswer(b.solution, b.content)).correct).toBe(true);
	});

	it('Inhalt der Lernenden verrät keine Lösung', () => {
		for (const data of all) {
			const json = JSON.stringify(buildTask(data, ids, Math.random).content);
			expect(json).not.toMatch(/correct|"true"|"false"/);
		}
	});

	it('choice: falsche Auswahl je Option markiert', () => {
		const b = built(all[5]!);
		if (b.content.type !== 'choice') throw new Error('Typ');
		const [o0, , o2] = b.content.options;
		expect(grade(b.solution, b.content, { type: 'choice', selected: [o0!.id, o2!.id] })).toEqual({
			correct: false,
			details: [true, true, false]
		});
	});

	it('order: gemischt und je Position geprüft', () => {
		const b = built(all[7]!);
		if (b.content.type !== 'order') throw new Error('Typ');
		const shown = b.content.items.map((s) => (s.item.kind === 'text' ? s.item.text : ''));
		expect(shown).not.toEqual(['1', '2', '3']);
		const r = grade(b.solution, b.content, {
			type: 'order',
			order: b.content.items.map((s) => s.id)
		});
		expect(r.correct).toBe(false);
	});

	it('choice: leere Auswahl ist falsch und verrät keine richtige Option', () => {
		const b = built(all[5]!);
		expect(grade(b.solution, b.content, { type: 'choice', selected: [] })).toEqual({
			correct: false,
			details: [true, true, true]
		});
	});

	it('truefalse: fehlende Angabe ist falsch', () => {
		const b = built(all[6]!);
		if (b.content.type !== 'truefalse') throw new Error('Typ');
		const [s0] = b.content.statements;
		expect(
			grade(b.solution, b.content, { type: 'truefalse', values: { [s0!.id]: true } }).details
		).toEqual([true, false]);
	});

	it('Validierung: Einfachauswahl braucht genau eine richtige Antwort', () => {
		const bad = { ...all[5]!, multiple: false };
		expect(taskInput.safeParse(bad).success).toBe(false);
	});

	it('itemImageIds', () => {
		expect(itemImageIds(all[5]!)).toEqual([img]);
		expect(itemImageIds(all[0]!)).toEqual([]);
	});
});
