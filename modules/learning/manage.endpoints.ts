/**
 * Verwaltung (Recht `learning.content.write`): Einheiten, Lernpfade, Aufgaben, Reihenfolgen und Fortschritt der
 * verwaltbaren Gruppen (`access.ts`). Fremdes → 404. Core-Dienste (members, Audit, Storage) nie in der Transaktion.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
	core,
	defineEndpoint,
	errors,
	num,
	richTextImageIds,
	rowsOf,
	sanitizeRichText,
	str,
	type AnyApiEndpoint,
	type Row,
	type Tx
} from '$lib/sdk/server';
import {
	jsonOf,
	manageableGroups,
	memberName,
	membersService,
	requireGroup,
	requireManaged
} from './access';
import { buildTask, grade, itemImageIds, solutionAnswer, type StoredSolution } from './grading';
import { imageFilePaths } from './images.endpoints';
import { db, removeFiles } from './files';
import {
	MAX_PATHS,
	MAX_TASKS,
	MAX_UNITS,
	PERM,
	groupParams,
	idParams,
	orderInput,
	pathInput,
	previewAnswerInput,
	taskInput,
	unitInput,
	type AnswerResult,
	type GroupRef,
	type LearnerContent,
	type ManagePath,
	type ManageTask,
	type PathProgress,
	type PathSummary,
	type PreviewPath,
	type TaskInput,
	type TaskType,
	type Unit
} from './schemas';

const tags = ['Modul: learning'];
const permission = PERM.contentWrite;

// --- Zeilen → DTOs -------------------------------------------------------------

const toPath = (r: Row): PathSummary => ({
	id: String(r.id),
	unitId: String(r.unit_id),
	title: String(r.title),
	description: str(r.description),
	position: num(r.position),
	published: r.published === true,
	taskCount: num(r.task_count)
});

const PATH_COLS = sql`p.id, p.unit_id, p.title, p.description, p.position, p.published,
	(SELECT count(*)::int FROM tasks t WHERE t.path_id = p.id) AS task_count`;

async function loadUnits(tx: Tx, where: SQL): Promise<Unit[]> {
	const units = await rowsOf(
		tx,
		sql`SELECT * FROM units u WHERE ${where} ORDER BY u.position, u.created_at, u.id`
	);
	if (!units.length) return [];
	const paths = await rowsOf(
		tx,
		sql`SELECT ${PATH_COLS} FROM paths p JOIN units u ON u.id = p.unit_id WHERE ${where}
			ORDER BY p.position, p.created_at, p.id`
	);
	return units.map((u) => ({
		id: String(u.id),
		groupId: String(u.group_id),
		title: String(u.title),
		description: str(u.description),
		position: num(u.position),
		paths: paths.filter((p) => p.unit_id === u.id).map(toPath)
	}));
}

const toTask = (r: Row): ManageTask => ({
	id: String(r.id),
	pathId: String(r.path_id),
	position: num(r.position),
	data: { ...jsonOf<StoredSolution>(r.solution).data, promptHtml: String(r.prompt_html ?? '') }
});

async function loadManagePath(tx: Tx, id: string, group: GroupRef): Promise<ManagePath> {
	const [p] = await rowsOf(
		tx,
		sql`SELECT ${PATH_COLS}, u.title AS unit_title FROM paths p JOIN units u ON u.id = p.unit_id
			WHERE p.id = ${id}`
	);
	const tasks = await rowsOf(
		tx,
		sql`SELECT * FROM tasks WHERE path_id = ${id} ORDER BY position, created_at, id`
	);
	return {
		...toPath(p!),
		unitTitle: String(p!.unit_title),
		groupId: group.id,
		groupName: group.name,
		tasks: tasks.map(toTask)
	};
}

// --- Prüfungen -------------------------------------------------------------------

/** Neue Reihenfolge muss genau alle vorhandenen IDs enthalten */
function assertSameIds(current: string[], ids: string[]) {
	const given = new Set(ids);
	const valid =
		given.size === ids.length &&
		ids.length === current.length &&
		current.every((id) => given.has(id));
	if (!valid) {
		throw errors.validation([
			{ path: ['ids'], message: 'Alle Einträge müssen genau einmal enthalten sein' }
		]);
	}
}

async function reorder(tx: Tx, table: 'units' | 'paths' | 'tasks', where: SQL, ids: string[]) {
	const t = sql.identifier(table);
	const current = (await rowsOf(tx, sql`SELECT id FROM ${t} WHERE ${where}`)).map((r) =>
		String(r.id)
	);
	assertSameIds(current, ids);
	for (const [i, id] of ids.entries()) {
		await tx.execute(sql`UPDATE ${t} SET position = ${i}, updated_at = now() WHERE id = ${id}`);
	}
}

async function assertRoom(tx: Tx, table: 'units' | 'paths' | 'tasks', where: SQL, max: number) {
	const [r] = await rowsOf(
		tx,
		sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${where}`
	);
	if (num(r?.n) >= max) throw errors.conflict(`Höchstens ${max} Einträge`);
}

const nextPosition = (table: 'units' | 'paths' | 'tasks', where: SQL) =>
	sql`(SELECT COALESCE(MAX(position), -1) + 1 FROM ${sql.identifier(table)} WHERE ${where})`;

/**
 * Aufgabentext bereinigen und alle verwendeten Bilder (Text + Items) gegen die Bilder des Pfads prüfen (422).
 * Gibt die Eingabe mit bereinigtem `promptHtml` zurück.
 */
async function cleanTask(tx: Tx, pathId: string, input: TaskInput): Promise<TaskInput> {
	const promptHtml = sanitizeRichText(input.promptHtml, { images: () => true });
	const own = new Set(
		(await rowsOf(tx, sql`SELECT id FROM images WHERE path_id = ${pathId}`)).map((r) =>
			String(r.id)
		)
	);
	const used = [...richTextImageIds(promptHtml), ...itemImageIds(input)];
	if (used.some((id) => !own.has(id))) {
		throw errors.validation([
			{ path: ['promptHtml'], message: 'Bild gehört nicht zu diesem Lernpfad' }
		]);
	}
	return { ...input, promptHtml };
}

/** Bilddateien der Pfade (vor dem Löschen sammeln, nach der Transaktion entfernen) */
async function imageFilesWhere(tx: Tx, where: SQL): Promise<string[]> {
	const rows = await rowsOf(
		tx,
		sql`SELECT i.id, i.path_id FROM images i JOIN paths p ON p.id = i.path_id WHERE ${where}`
	);
	return imageFilePaths(rows.map((r) => ({ id: String(r.id), pathId: String(r.path_id) })));
}

const audit = (
	ctx: Parameters<typeof core.audit.logFromContext>[0],
	action: string,
	target: string,
	metadata?: Record<string, unknown>
) => core.audit.logFromContext(ctx, `learning.${action}`, { target, metadata });

// --- Endpunkte -------------------------------------------------------------------

export const manageEndpoints: AnyApiEndpoint[] = [
	defineEndpoint({
		method: 'GET',
		path: '/manage/groups',
		summary: 'Verwaltbare Gruppen (geleitete; mit „alle Gruppen“ alle)',
		tags,
		permission,
		handler: async ({ ctx }): Promise<GroupRef[]> => manageableGroups(ctx)
	}),
	defineEndpoint({
		method: 'GET',
		path: '/manage/groups/:groupId/units',
		summary: 'Einheiten einer Gruppe mit Lernpfaden',
		tags,
		permission,
		params: groupParams,
		handler: async ({ ctx, params }): Promise<Unit[]> => {
			requireGroup(await manageableGroups(ctx), params.groupId);
			return db().transaction((tx) => loadUnits(tx, sql`u.group_id = ${params.groupId}`));
		}
	}),
	defineEndpoint({
		method: 'POST',
		path: '/manage/groups/:groupId/units',
		summary: 'Einheit anlegen',
		tags,
		permission,
		params: groupParams,
		body: unitInput,
		handler: async ({ ctx, params, body }): Promise<Unit> => {
			requireGroup(await manageableGroups(ctx), params.groupId);
			const id = crypto.randomUUID();
			const where = sql`group_id = ${params.groupId}`;
			const unit = await db().transaction(async (tx) => {
				await tx.execute(
					sql`SELECT pg_advisory_xact_lock(hashtext(${`learning:units:${params.groupId}`}))`
				);
				await assertRoom(tx, 'units', where, MAX_UNITS);
				await tx.execute(
					sql`INSERT INTO units (id, group_id, title, description, position, created_by)
						VALUES (${id}, ${params.groupId}, ${body.title}, ${body.description},
							${nextPosition('units', where)}, ${ctx.userId ?? null})`
				);
				return (await loadUnits(tx, sql`u.id = ${id}`))[0]!;
			});
			await audit(ctx, 'unit.created', id, { groupId: params.groupId });
			return unit;
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/manage/groups/:groupId/units/order',
		summary: 'Reihenfolge der Einheiten einer Gruppe',
		tags,
		permission,
		params: groupParams,
		body: orderInput,
		handler: async ({ ctx, params, body }): Promise<Unit[]> => {
			requireGroup(await manageableGroups(ctx), params.groupId);
			const units = await db().transaction(async (tx) => {
				await reorder(tx, 'units', sql`group_id = ${params.groupId}`, body.ids);
				return loadUnits(tx, sql`u.group_id = ${params.groupId}`);
			});
			await audit(ctx, 'units.reordered', params.groupId);
			return units;
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/units/:id',
		summary: 'Einheit ändern',
		tags,
		permission,
		params: idParams,
		body: unitInput,
		handler: async ({ ctx, params, body }): Promise<Unit> => {
			const groups = await manageableGroups(ctx);
			const unit = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'unit', params.id);
				await tx.execute(
					sql`UPDATE units SET title = ${body.title}, description = ${body.description}, updated_at = now()
						WHERE id = ${params.id}`
				);
				return (await loadUnits(tx, sql`u.id = ${params.id}`))[0]!;
			});
			await audit(ctx, 'unit.updated', params.id);
			return unit;
		}
	}),
	defineEndpoint({
		method: 'DELETE',
		path: '/units/:id',
		summary: 'Einheit samt Lernpfaden, Aufgaben, Antworten und Bildern löschen',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }) => {
			const groups = await manageableGroups(ctx);
			const files = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'unit', params.id);
				const list = await imageFilesWhere(tx, sql`p.unit_id = ${params.id}`);
				await tx.execute(sql`DELETE FROM units WHERE id = ${params.id}`);
				return list;
			});
			await removeFiles(files);
			await audit(ctx, 'unit.deleted', params.id);
			return { id: params.id, deleted: true };
		}
	}),
	defineEndpoint({
		method: 'POST',
		path: '/units/:id/paths',
		summary: 'Lernpfad anlegen',
		tags,
		permission,
		params: idParams,
		body: pathInput,
		handler: async ({ ctx, params, body }): Promise<PathSummary> => {
			const groups = await manageableGroups(ctx);
			const id = crypto.randomUUID();
			const where = sql`unit_id = ${params.id}`;
			const path = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'unit', params.id);
				await tx.execute(
					sql`SELECT pg_advisory_xact_lock(hashtext(${`learning:paths:${params.id}`}))`
				);
				await assertRoom(tx, 'paths', where, MAX_PATHS);
				await tx.execute(
					sql`INSERT INTO paths (id, unit_id, title, description, position, published, created_by)
						VALUES (${id}, ${params.id}, ${body.title}, ${body.description}, ${nextPosition('paths', where)},
							${body.published ?? false}, ${ctx.userId ?? null})`
				);
				const [r] = await rowsOf(tx, sql`SELECT ${PATH_COLS} FROM paths p WHERE p.id = ${id}`);
				return toPath(r!);
			});
			await audit(ctx, 'path.created', id, { unitId: params.id });
			return path;
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/units/:id/paths/order',
		summary: 'Reihenfolge der Lernpfade einer Einheit',
		tags,
		permission,
		params: idParams,
		body: orderInput,
		handler: async ({ ctx, params, body }): Promise<Unit> => {
			const groups = await manageableGroups(ctx);
			const unit = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'unit', params.id);
				await reorder(tx, 'paths', sql`unit_id = ${params.id}`, body.ids);
				return (await loadUnits(tx, sql`u.id = ${params.id}`))[0]!;
			});
			await audit(ctx, 'paths.reordered', params.id);
			return unit;
		}
	}),
	defineEndpoint({
		method: 'GET',
		path: '/paths/:id/progress',
		summary: 'Fortschritt der Gruppenmitglieder in einem Lernpfad',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }): Promise<PathProgress> => {
			const groups = await manageableGroups(ctx);
			const { group, path } = await db().transaction(async (tx) => {
				const g = await requireManaged(tx, groups, 'path', params.id);
				return { group: g, path: await loadManagePath(tx, params.id, g) };
			});
			const svc = await membersService();
			const ids = (await svc.listGroupMemberIds([group.id]))[group.id] ?? [];
			const contacts = ids.length ? await svc.listMemberContacts({ ids }) : [];
			const answers =
				ids.length && path.tasks.length
					? await db().transaction((tx) =>
							rowsOf(
								tx,
								sql`SELECT a.member_id, a.task_id, a.correct, a.tries FROM answers a
									JOIN tasks t ON t.id = a.task_id WHERE t.path_id = ${params.id}`
							)
						)
					: [];
			return {
				path: {
					id: path.id,
					title: path.title,
					unitTitle: path.unitTitle,
					groupName: group.name
				},
				tasks: path.tasks.map((t) => ({
					id: t.id,
					position: t.position,
					type: t.data.type as TaskType
				})),
				members: contacts
					.map((c) => ({
						id: c.id,
						name: memberName(c),
						results: Object.fromEntries(
							answers
								.filter((a) => a.member_id === c.id)
								.map((a) => [
									String(a.task_id),
									{ correct: a.correct === true, tries: num(a.tries) }
								])
						)
					}))
					.sort((a, b) => a.name.localeCompare(b.name, 'de'))
			};
		}
	}),
	defineEndpoint({
		method: 'GET',
		path: '/paths/:id/preview',
		summary: 'Vorschau wie für Lernende (auch Entwürfe), je Aufgabe mit richtiger Antwort',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }): Promise<PreviewPath> => {
			const groups = await manageableGroups(ctx);
			return db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'path', params.id);
				const [p] = await rowsOf(
					tx,
					sql`SELECT p.id, p.title, p.description, p.published, u.title AS unit_title
						FROM paths p JOIN units u ON u.id = p.unit_id WHERE p.id = ${params.id}`
				);
				const tasks = await rowsOf(
					tx,
					sql`SELECT id, position, prompt_html, content, solution FROM tasks
						WHERE path_id = ${params.id} ORDER BY position, created_at, id`
				);
				return {
					id: String(p!.id),
					title: String(p!.title),
					description: str(p!.description),
					unitTitle: String(p!.unit_title),
					published: p!.published === true,
					member: { id: '', name: 'Vorschau' },
					tasks: tasks.map((t) => {
						const content = jsonOf<LearnerContent>(t.content);
						return {
							id: String(t.id),
							position: num(t.position),
							promptHtml: String(t.prompt_html ?? ''),
							content,
							answer: null,
							solution: solutionAnswer(jsonOf<StoredSolution>(t.solution), content)
						};
					})
				};
			});
		}
	}),
	defineEndpoint({
		method: 'POST',
		path: '/preview/tasks/:id/answer',
		summary: 'Antwort in der Vorschau prüfen (speichert nichts)',
		tags,
		permission,
		params: idParams,
		body: previewAnswerInput,
		handler: async ({ ctx, params, body }): Promise<AnswerResult> => {
			const groups = await manageableGroups(ctx);
			const [t] = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'task', params.id);
				return rowsOf(tx, sql`SELECT content, solution FROM tasks WHERE id = ${params.id}`);
			});
			const result = grade(
				jsonOf<StoredSolution>(t!.solution),
				jsonOf<LearnerContent>(t!.content),
				body.answer
			);
			return { ...result, tries: 1 };
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/paths/:id/tasks/order',
		summary: 'Reihenfolge der Aufgaben eines Lernpfads',
		tags,
		permission,
		params: idParams,
		body: orderInput,
		handler: async ({ ctx, params, body }): Promise<ManagePath> => {
			const groups = await manageableGroups(ctx);
			const path = await db().transaction(async (tx) => {
				const g = await requireManaged(tx, groups, 'path', params.id);
				await reorder(tx, 'tasks', sql`path_id = ${params.id}`, body.ids);
				return loadManagePath(tx, params.id, g);
			});
			await audit(ctx, 'tasks.reordered', params.id);
			return path;
		}
	}),
	defineEndpoint({
		method: 'POST',
		path: '/paths/:id/tasks',
		summary: 'Aufgabe anlegen (mit Musterlösung)',
		description:
			'Bilder im Aufgabentext und in Items (Zuordnung, Auswahl, Reihenfolge, Kategorien) müssen zu diesem Lernpfad gehören (sonst 422).',
		tags,
		permission,
		params: idParams,
		body: taskInput,
		handler: async ({ ctx, params, body }): Promise<ManageTask> => {
			const groups = await manageableGroups(ctx);
			const id = crypto.randomUUID();
			const where = sql`path_id = ${params.id}`;
			const task = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'path', params.id);
				await tx.execute(
					sql`SELECT pg_advisory_xact_lock(hashtext(${`learning:tasks:${params.id}`}))`
				);
				await assertRoom(tx, 'tasks', where, MAX_TASKS);
				const data = await cleanTask(tx, params.id, body);
				const built = buildTask(data);
				await tx.execute(
					sql`INSERT INTO tasks (id, path_id, position, type, prompt_html, content, solution)
						VALUES (${id}, ${params.id}, ${nextPosition('tasks', where)}, ${data.type}, ${data.promptHtml},
							${JSON.stringify(built.content)}::jsonb, ${JSON.stringify(built.solution)}::jsonb)`
				);
				const [r] = await rowsOf(tx, sql`SELECT * FROM tasks WHERE id = ${id}`);
				return toTask(r!);
			});
			await audit(ctx, 'task.created', id, { pathId: params.id, type: body.type });
			return task;
		}
	}),
	defineEndpoint({
		method: 'GET',
		path: '/paths/:id',
		summary: 'Lernpfad mit Aufgaben und Musterlösungen',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }): Promise<ManagePath> => {
			const groups = await manageableGroups(ctx);
			return db().transaction(async (tx) =>
				loadManagePath(tx, params.id, await requireManaged(tx, groups, 'path', params.id))
			);
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/paths/:id',
		summary: 'Lernpfad ändern (Titel, Beschreibung, veröffentlicht)',
		tags,
		permission,
		params: idParams,
		body: pathInput,
		handler: async ({ ctx, params, body }): Promise<ManagePath> => {
			const groups = await manageableGroups(ctx);
			const path = await db().transaction(async (tx) => {
				const g = await requireManaged(tx, groups, 'path', params.id);
				const published = body.published === undefined ? sql`published` : sql`${body.published}`;
				await tx.execute(
					sql`UPDATE paths SET title = ${body.title}, description = ${body.description},
						published = ${published}, updated_at = now() WHERE id = ${params.id}`
				);
				return loadManagePath(tx, params.id, g);
			});
			await audit(ctx, 'path.updated', params.id, { published: path.published });
			return path;
		}
	}),
	defineEndpoint({
		method: 'DELETE',
		path: '/paths/:id',
		summary: 'Lernpfad samt Aufgaben, Antworten und Bildern löschen',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }) => {
			const groups = await manageableGroups(ctx);
			const files = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'path', params.id);
				const list = await imageFilesWhere(tx, sql`p.id = ${params.id}`);
				await tx.execute(sql`DELETE FROM paths WHERE id = ${params.id}`);
				return list;
			});
			await removeFiles(files);
			await audit(ctx, 'path.deleted', params.id);
			return { id: params.id, deleted: true };
		}
	}),
	defineEndpoint({
		method: 'PUT',
		path: '/tasks/:id',
		summary: 'Aufgabe ändern (bisherige Antworten werden gelöscht)',
		tags,
		permission,
		params: idParams,
		body: taskInput,
		handler: async ({ ctx, params, body }): Promise<ManageTask> => {
			const groups = await manageableGroups(ctx);
			const task = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'task', params.id);
				const [t] = await rowsOf(tx, sql`SELECT path_id FROM tasks WHERE id = ${params.id}`);
				const data = await cleanTask(tx, String(t!.path_id), body);
				const built = buildTask(data);
				await tx.execute(
					sql`UPDATE tasks SET type = ${data.type}, prompt_html = ${data.promptHtml},
						content = ${JSON.stringify(built.content)}::jsonb,
						solution = ${JSON.stringify(built.solution)}::jsonb, updated_at = now()
						WHERE id = ${params.id}`
				);
				// Slot-IDs/Lösung neu → alte Antworten passen nicht mehr
				await tx.execute(sql`DELETE FROM answers WHERE task_id = ${params.id}`);
				const [r] = await rowsOf(tx, sql`SELECT * FROM tasks WHERE id = ${params.id}`);
				return toTask(r!);
			});
			await audit(ctx, 'task.updated', params.id, { type: body.type });
			return task;
		}
	}),
	defineEndpoint({
		method: 'DELETE',
		path: '/tasks/:id',
		summary: 'Aufgabe samt Antworten löschen',
		tags,
		permission,
		params: idParams,
		handler: async ({ ctx, params }) => {
			const groups = await manageableGroups(ctx);
			await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'task', params.id);
				await tx.execute(sql`DELETE FROM tasks WHERE id = ${params.id}`);
			});
			await audit(ctx, 'task.deleted', params.id);
			return { id: params.id, deleted: true };
		}
	})
];
