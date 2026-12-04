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
	type MatchSlot,
	type TaskInput
} from './schemas';

/** Inhalt der Spalte `tasks.solution` */
export interface StoredSolution {
	data: TaskInput;
	/** nur `match`: linke Slot-ID → richtige rechte Slot-ID */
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
	switch (data.type) {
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
				const l = { id: newId(), item: pair.left };
				const r = { id: newId(), item: pair.right };
				left.push(l);
				right.push(r);
				key[l.id] = r.id;
			}
			return {
				content: { type: 'match', left, right: shuffle(right, random) },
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
	let details: boolean[];
	if (data.type === 'text' && answer.type === 'text') {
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
		const key = solution.key ?? {};
		details = content.left.map((slot) => answer.pairs[slot.id] === key[slot.id]);
	} else {
		details = [false];
	}
	return { correct: details.length > 0 && details.every(Boolean), details };
}
