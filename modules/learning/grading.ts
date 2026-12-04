/**
 * Aufgaben aufbereiten und Antworten prüfen (rein, nur Server). `buildTask` trennt die Eingabe der Leitung in
 * die Sicht der Lernenden (`content`) und die Lösung (`solution`, verlässt den Server nur Richtung Leitung).
 */
import {
	normalizeAnswer,
	parseCloze,
	parseNumber,
	type AnswerInput,
	type LearnerContent,
	type MatchItem,
	type MatchSlot,
	type TaskInput
} from './schemas';

/** Inhalt der Spalte `tasks.solution` */
export interface StoredSolution {
	data: TaskInput;
	/**
	 * Neutrale IDs → Lösung: match linker Slot → rechter Slot, categorize Item → Kategorie,
	 * truefalse Aussage → 'true'|'false', choice richtige Option → 'true', order Slot → Position (als Text)
	 */
	key?: Record<string, string>;
}

export interface BuiltTask {
	content: LearnerContent;
	solution: StoredSolution;
}

function shuffle<T>(list: T[], random: () => number): T[] {
	const a = [...list];
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[a[i], a[j]] = [a[j]!, a[i]!];
	}
	// Reihenfolge darf nicht die Lösung verraten: unverändert → um eins rotieren
	if (a.length > 1 && a.every((x, i) => x === list[i])) a.push(a.shift()!);
	return a;
}

export function buildTask(
	data: TaskInput,
	newId: () => string = () => crypto.randomUUID(),
	random: () => number = Math.random
): BuiltTask {
	const slot = (item: MatchItem): MatchSlot => ({ id: newId(), item });
	switch (data.type) {
		case 'info':
			return { content: { type: 'info' }, solution: { data } };
		case 'text':
			return { content: { type: 'text' }, solution: { data } };
		case 'cloze':
			return { content: { type: 'cloze', parts: parseCloze(data.text).parts }, solution: { data } };
		case 'math':
			return { content: { type: 'math', unit: data.unit ?? null }, solution: { data } };
		case 'match': {
			const left: MatchSlot[] = [];
			const right: MatchSlot[] = [];
			const key: Record<string, string> = {};
			for (const pair of data.pairs) {
				const l = slot(pair.left);
				const r = slot(pair.right);
				left.push(l);
				right.push(r);
				key[l.id] = r.id;
			}
			return {
				content: { type: 'match', left, right: shuffle(right, random) },
				solution: { data, key }
			};
		}
		case 'choice': {
			const options = data.options.map((o) => slot(o.item));
			const key: Record<string, string> = {};
			data.options.forEach((o, i) => {
				if (o.correct) key[options[i]!.id] = 'true';
			});
			return {
				content: { type: 'choice', multiple: data.multiple, options },
				solution: { data, key }
			};
		}
		case 'truefalse': {
			const statements = data.statements.map((s) => ({ id: newId(), text: s.text }));
			const key = Object.fromEntries(
				statements.map((s, i) => [s.id, String(data.statements[i]!.true)])
			);
			return { content: { type: 'truefalse', statements }, solution: { data, key } };
		}
		case 'order': {
			const items = data.items.map(slot);
			const key = Object.fromEntries(items.map((s, i) => [s.id, String(i)]));
			return {
				content: { type: 'order', items: shuffle(items, random) },
				solution: { data, key }
			};
		}
		case 'categorize': {
			const categories = data.categories.map((c) => ({ id: newId(), name: c.name }));
			const items: MatchSlot[] = [];
			const key: Record<string, string> = {};
			data.categories.forEach((c, ci) => {
				for (const item of c.items) {
					const s = slot(item);
					items.push(s);
					key[s.id] = categories[ci]!.id;
				}
			});
			return {
				content: { type: 'categorize', categories, items: shuffle(items, random) },
				solution: { data, key }
			};
		}
	}
}

/** Prüft eine Antwort; anderer Typ als die Aufgabe → alles falsch */
export function grade(
	solution: StoredSolution,
	content: LearnerContent,
	answer: AnswerInput
): { correct: boolean; details: boolean[] } {
	const data = solution.data;
	const key = solution.key ?? {};
	let details: boolean[];
	let correct: boolean | undefined;
	if (data.type === 'info' && answer.type === 'info') {
		details = [true];
	} else if (data.type === 'text' && answer.type === 'text') {
		const given = normalizeAnswer(answer.text);
		details = [data.answers.some((a) => normalizeAnswer(a) === given)];
	} else if (data.type === 'cloze' && answer.type === 'cloze') {
		details = parseCloze(data.text).gaps.map((allowed, i) => {
			const given = normalizeAnswer(answer.gaps[i] ?? '');
			return allowed.some((a) => normalizeAnswer(a) === given);
		});
	} else if (data.type === 'math' && answer.type === 'math') {
		const n = parseNumber(answer.value);
		// kleiner Puffer gegen Gleitkomma-Rundung (0.1 + 0.2)
		details = [n !== null && Math.abs(n - data.value) <= data.tolerance + 1e-9];
	} else if (data.type === 'match' && answer.type === 'match' && content.type === 'match') {
		details = content.left.map((slot) => answer.pairs[slot.id] === key[slot.id]);
	} else if (data.type === 'choice' && answer.type === 'choice' && content.type === 'choice') {
		const selected = new Set(answer.selected);
		const full = content.options.map((o) => selected.has(o.id) === (key[o.id] === 'true'));
		correct = full.every(Boolean);
		// Rückmeldung nur zu gewählten Optionen – sonst verrät ein leerer Versuch die richtigen
		details = content.options.map((o, i) => !selected.has(o.id) || full[i]!);
	} else if (
		data.type === 'truefalse' &&
		answer.type === 'truefalse' &&
		content.type === 'truefalse'
	) {
		details = content.statements.map((s) => {
			const v = answer.values[s.id];
			return v !== undefined && String(v) === key[s.id];
		});
	} else if (data.type === 'order' && answer.type === 'order' && content.type === 'order') {
		details = content.items.map((_, pos) => {
			const id = answer.order[pos];
			return id !== undefined && key[id] === String(pos);
		});
	} else if (
		data.type === 'categorize' &&
		answer.type === 'categorize' &&
		content.type === 'categorize'
	) {
		details = content.items.map((s) => answer.assign[s.id] === key[s.id]);
	} else {
		details = [false];
	}
	return { correct: correct ?? (details.length > 0 && details.every(Boolean)), details };
}

/** Die richtige Antwort als Eingabe (Vorschau „Lösung zeigen“); `grade` damit ist immer richtig */
export function solutionAnswer(solution: StoredSolution, content: LearnerContent): AnswerInput {
	const data = solution.data;
	const key = solution.key ?? {};
	switch (data.type) {
		case 'info':
			return { type: 'info' };
		case 'text':
			return { type: 'text', text: data.answers[0] ?? '' };
		case 'cloze':
			return { type: 'cloze', gaps: parseCloze(data.text).gaps.map((g) => g[0] ?? '') };
		case 'math':
			return { type: 'math', value: String(data.value) };
		case 'match':
			return { type: 'match', pairs: { ...key } };
		case 'choice':
			return { type: 'choice', selected: Object.keys(key).filter((id) => key[id] === 'true') };
		case 'truefalse':
			return {
				type: 'truefalse',
				values: Object.fromEntries(Object.entries(key).map(([id, v]) => [id, v === 'true']))
			};
		case 'order': {
			const ids = content.type === 'order' ? content.items.map((s) => s.id) : Object.keys(key);
			return { type: 'order', order: [...ids].sort((a, b) => Number(key[a]) - Number(key[b])) };
		}
		case 'categorize':
			return { type: 'categorize', assign: { ...key } };
	}
}

/** Alle Bild-IDs der Items einer Aufgabe (ohne Bilder im Aufgabentext) */
export function itemImageIds(data: TaskInput): string[] {
	const items: MatchItem[] =
		data.type === 'match'
			? data.pairs.flatMap((p) => [p.left, p.right])
			: data.type === 'choice'
				? data.options.map((o) => o.item)
				: data.type === 'order'
					? data.items
					: data.type === 'categorize'
						? data.categories.flatMap((c) => c.items)
						: [];
	return items.flatMap((i) => (i.kind === 'image' ? [i.imageId] : []));
}
