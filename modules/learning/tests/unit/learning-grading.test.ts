/** Lernen: Aufgaben aufbereiten und prüfen (rein) */
import { describe, expect, it } from 'vitest';
import { buildTask, grade } from '$modules/learning/grading';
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
