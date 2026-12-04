/**
 * Lernen (Recht `learning.path.learn`): veröffentlichte Pfade der Gruppen verknüpfter Mitglieder (eigenes Konto,
 * Eltern). Lernende bekommen nur `tasks.content` und Ergebnisse – `tasks.solution` verlässt hier nie den Server.
 */
import { sql } from 'drizzle-orm';
import { defineEndpoint, inList, num, rowsOf, str, type AnyApiEndpoint } from '$lib/sdk/server';
import {
	jsonOf,
	linkedMember,
	memberName,
	membersService,
	requireLearnable,
	notFound
} from './access';
import { db } from './files';
import { grade, type StoredSolution } from './grading';
import {
	PERM,
	idParams,
	learnPathQuery,
	submitAnswerInput,
	type AnswerInput,
	type AnswerResult,
	type LearnerContent,
	type LearnOverview,
	type LearnPath
} from './schemas';

const tags = ['Modul: learning'];
const permission = PERM.pathLearn;

export const learnEndpoints: AnyApiEndpoint[] = [
	defineEndpoint({
		method: 'GET',
		path: '/learn',
		summary: 'Veröffentlichte Lernpfade je verknüpftem Mitglied (mit Fortschritt)',
		tags,
		permission,
		handler: async ({ ctx }): Promise<LearnOverview> => {
			const linked = ctx.userId ? await (await membersService()).listLinkedMembers(ctx) : [];
			const groupIds = [...new Set(linked.flatMap((m) => m.groups.map((g) => g.id)))];
			const memberIds = linked.map((m) => m.id);
			const { units, paths, done } = groupIds.length
				? await db().transaction(async (tx) => ({
						units: await rowsOf(
							tx,
							sql`SELECT id, group_id, title, description FROM units WHERE group_id IN (${inList(groupIds)})
								ORDER BY position, created_at, id`
						),
						paths: await rowsOf(
							tx,
							sql`SELECT p.id, p.unit_id, p.title, p.description,
									(SELECT count(*)::int FROM tasks t WHERE t.path_id = p.id) AS task_count
								FROM paths p JOIN units u ON u.id = p.unit_id
								WHERE p.published AND u.group_id IN (${inList(groupIds)})
								ORDER BY p.position, p.created_at, p.id`
						),
						done: await rowsOf(
							tx,
							sql`SELECT a.member_id, t.path_id, count(*)::int AS n FROM answers a
								JOIN tasks t ON t.id = a.task_id
								WHERE a.correct AND a.member_id IN (${inList(memberIds)})
								GROUP BY a.member_id, t.path_id`
						)
					}))
				: { units: [], paths: [], done: [] };
			return {
				members: linked.map((m) => ({
					id: m.id,
					name: memberName(m),
					groups: m.groups
						.map((g) => ({
							id: g.id,
							name: g.name,
							units: units
								.filter((u) => u.group_id === g.id)
								.map((u) => ({
									id: String(u.id),
									title: String(u.title),
									description: str(u.description),
									paths: paths
										.filter((p) => p.unit_id === u.id)
										.map((p) => ({
											id: String(p.id),
											title: String(p.title),
											description: str(p.description),
											taskCount: num(p.task_count),
											doneCount: num(
												done.find((d) => d.member_id === m.id && d.path_id === p.id)?.n
											)
										}))
								}))
								// nur Einheiten mit veröffentlichten Pfaden
								.filter((u) => u.paths.length)
						}))
						.filter((g) => g.units.length)
				}))
			};
		}
	}),
	defineEndpoint({
		method: 'GET',
		path: '/learn/paths/:id',
		summary: 'Lernpfad für ein verknüpftes Mitglied (ohne Lösungen, mit letzten Antworten)',
		tags,
		permission,
		params: idParams,
		query: learnPathQuery,
		handler: async ({ ctx, params, query }): Promise<LearnPath> => {
			const member = await linkedMember(ctx, query.member);
			return db().transaction(async (tx) => {
				const [p] = await rowsOf(
					tx,
					sql`SELECT p.id, p.title, p.description, p.published, u.group_id, u.title AS unit_title
						FROM paths p JOIN units u ON u.id = p.unit_id WHERE p.id = ${params.id}`
				);
				if (!p) throw notFound();
				requireLearnable(member, p);
				const tasks = await rowsOf(
					tx,
					sql`SELECT t.id, t.position, t.prompt_html, t.content, t.solution,
							a.answer, a.correct, a.tries
						FROM tasks t LEFT JOIN answers a ON a.task_id = t.id AND a.member_id = ${member.id}
						WHERE t.path_id = ${params.id} ORDER BY t.position, t.created_at, t.id`
				);
				return {
					id: String(p.id),
					title: String(p.title),
					description: str(p.description),
					unitTitle: String(p.unit_title),
					member: { id: member.id, name: memberName(member) },
					tasks: tasks.map((t) => {
						const content = jsonOf<LearnerContent>(t.content);
						let answer = null;
						if (t.answer != null) {
							const value = jsonOf<AnswerInput>(t.answer);
							// Details neu berechnen (gespeichert wird nur das Gesamtergebnis)
							const { details } = grade(jsonOf<StoredSolution>(t.solution), content, value);
							answer = { value, correct: t.correct === true, details, tries: num(t.tries) };
						}
						return {
							id: String(t.id),
							position: num(t.position),
							promptHtml: String(t.prompt_html ?? ''),
							content,
							answer
						};
					})
				};
			});
		}
	}),
	defineEndpoint({
		method: 'POST',
		path: '/learn/tasks/:id/answer',
		summary: 'Antwort abgeben und prüfen (für ein verknüpftes Mitglied)',
		tags,
		permission,
		params: idParams,
		body: submitAnswerInput,
		// Antworten sind häufig und gehören den Lernenden – kein Audit-Eintrag
		handler: async ({ ctx, params, body }): Promise<AnswerResult> => {
			const member = await linkedMember(ctx, body.memberId);
			return db().transaction(async (tx) => {
				const [t] = await rowsOf(
					tx,
					sql`SELECT t.content, t.solution, p.published, u.group_id FROM tasks t
						JOIN paths p ON p.id = t.path_id JOIN units u ON u.id = p.unit_id
						WHERE t.id = ${params.id}`
				);
				if (!t) throw notFound();
				requireLearnable(member, t);
				const result = grade(
					jsonOf<StoredSolution>(t.solution),
					jsonOf<LearnerContent>(t.content),
					body.answer
				);
				const [a] = await rowsOf(
					tx,
					sql`INSERT INTO answers (member_id, task_id, answer, correct)
						VALUES (${member.id}, ${params.id}, ${JSON.stringify(body.answer)}::jsonb, ${result.correct})
						ON CONFLICT (member_id, task_id) DO UPDATE SET answer = EXCLUDED.answer,
							correct = EXCLUDED.correct, tries = answers.tries + 1, updated_at = now()
						RETURNING tries`
				);
				return { ...result, tries: num(a!.tries) };
			});
		}
	})
];
