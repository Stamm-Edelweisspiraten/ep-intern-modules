/**
 * Modul `learning`: Verwaltung je geleiteter Gruppe (fremde Gruppe → 404), Lernende (verknüpfte Mitglieder) sehen nur
 * veröffentlichte Pfade ohne Lösung, Prüfung aller vier Aufgabentypen, Fortschritt, Bilder, Validierung, Reset-Daten.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { useTestDatabase } from '$testing';
import { installFakeStorage, uninstallFakeStorage } from '$testing';
import { getDb, schema } from '$testing';
import { contextForUser } from '$testing';
import { bootstrapAdmin, createUser } from '$testing';
import { createRole } from '$testing';
import { registerModule } from '$testing';
import { disableModule, enableModule, syncModules } from '$testing';
import { registerCoreApi } from '$testing';
import { handleApiRequest } from '$testing';
import { createApiKey } from '$testing';
import { resetAllForTests } from '$testing';
import { core } from '$testing';
import membersModule from '$modules/members/module';
import learningModule from '$modules/learning/module';
import type {
	AnswerResult,
	GroupRef,
	LearnOverview,
	LearnPath,
	ManagePath,
	ManageTask,
	PathProgress,
	PathSummary,
	Unit
} from '$modules/learning/schemas';
import type { RequestContext } from '$lib/sdk/types';

const ROOT = 'http://localhost:5173/api/v1/modules';
const keys: Record<string, string> = {};
const userIds: Record<string, string> = {};
let admin: RequestContext;

interface Res<T = unknown> {
	status: number;
	body: { data?: T; error?: { code: string; message: string; details?: unknown } };
}

const ctxOf = async (id: string) => (await contextForUser(id))!.ctx;

async function raw(
	who: string,
	method: string,
	path: string,
	body?: BodyInit,
	json = false,
	moduleId = 'learning'
) {
	resetAllForTests();
	const headers = new Headers({ authorization: `Bearer ${keys[who]}` });
	if (json) headers.set('content-type', 'application/json');
	const url = new URL(`${ROOT}/${moduleId}${path}`);
	return handleApiRequest({
		request: new Request(url, { method, headers, body }),
		url,
		ip: '127.0.0.1'
	});
}

async function call<T = unknown>(
	who: string,
	method: string,
	path: string,
	json?: unknown,
	moduleId = 'learning'
): Promise<Res<T>> {
	const res = await raw(
		who,
		method,
		path,
		json === undefined ? undefined : JSON.stringify(json),
		json !== undefined,
		moduleId
	);
	return { status: res.status, body: await res.json() };
}

function ok<T>(res: Res<T>, status = 200): T {
	expect(res.status, JSON.stringify(res.body)).toBe(status);
	return res.body.data as T;
}

function fail(res: Res, status: number, code: string) {
	expect(res.status, JSON.stringify(res.body)).toBe(status);
	expect(res.body.error?.code).toBe(code);
}

async function membersPost(path: string, json: unknown): Promise<string> {
	return ok<{ id: string }>(await call('admin', 'POST', path, json, 'members'), 201).id;
}

const createMember = (over: Record<string, unknown>) =>
	membersPost('/members', {
		birthDate: '2012-05-17',
		street: 'Musterweg 1',
		postalCode: '28357',
		city: 'Bremen',
		stage: 'pfadfinder',
		...over
	});

async function addUser(who: string, perms: string[]) {
	const roleId = await createRole(admin, { name: `role-${who}`, permissions: perms });
	const id = await createUser(admin, {
		name: `Person ${who}`,
		email: `${who}@example.test`,
		password: 'a-long-enough-pw',
		roleIds: [roleId]
	});
	userIds[who] = id;
	keys[who] = (await createApiKey(await ctxOf(id), { name: who, scopes: perms })).key;
}

async function upload(who: string, pathId: string) {
	const buf = await sharp({
		create: { width: 400, height: 300, channels: 3, background: '#336699' }
	})
		.jpeg()
		.toBuffer();
	const fd = new FormData();
	fd.set('file', new File([new Uint8Array(buf) as BlobPart], 'bild.jpg', { type: 'image/jpeg' }));
	const res = await raw(who, 'POST', `/paths/${pathId}/images`, fd);
	return { status: res.status, body: await res.json() } as Res<{ id: string; src: string }>;
}

let groupA: string;
let groupB: string;
let anna: string; // in A, mit learner verknüpft
let bert: string; // in A, nicht verknüpft
let unitA: Unit;
let unitB: Unit;
let path: PathSummary;
let draft: PathSummary;
const tasks: Record<string, ManageTask> = {};
let imageId: string;

beforeAll(async () => {
	await useTestDatabase();
	registerCoreApi();
	registerModule(membersModule);
	registerModule(learningModule);
	await syncModules();
	await bootstrapAdmin('admin@example.test', 'correct-horse-battery');
	const [u] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	admin = await ctxOf(u!.id);
	await enableModule(admin, 'members');
	await enableModule(admin, 'learning');
	admin = await ctxOf(u!.id);
	keys.admin = (
		await createApiKey(admin, {
			name: 'admin',
			scopes: [...membersModule.manifest.permissions, ...learningModule.manifest.permissions]
		})
	).key;

	const lea = await createMember({
		firstName: 'Lea',
		lastName: 'Leitung',
		birthDate: '1995-01-01'
	});
	groupA = await membersPost('/groups', { name: 'Sippe Falke', type: 'sippe', leaderIds: [lea] });
	groupB = await membersPost('/groups', { name: 'Meute Wolf', type: 'meute', leaderIds: [lea] });
	anna = await createMember({ firstName: 'Anna', lastName: 'Albrecht', groupIds: [groupA] });
	bert = await createMember({ firstName: 'Bert', lastName: 'Berger', groupIds: [groupA] });
	await createMember({ firstName: 'Wanda', lastName: 'Wolf', groupIds: [groupB] });

	await addUser('leader', ['core.api.manage', 'learning.content.write', 'learning.path.learn']);
	await addUser('learner', ['core.api.manage', 'learning.path.learn']);
	await addUser('outsider', ['core.api.manage', 'learning.path.learn']);
	await core.database.forModule('members').transaction(async (tx) => {
		await tx.execute(
			sql`INSERT INTO group_leader_users (group_id, user_id) VALUES (${groupA}, ${userIds.leader})`
		);
		await tx.execute(
			sql`INSERT INTO member_user_links (member_id, user_id, relation)
				VALUES (${anna}, ${userIds.learner}, 'Mutter')`
		);
	});
	await installFakeStorage(admin);
});

afterAll(() => uninstallFakeStorage());

describe('Verwaltung', () => {
	it('zeigt nur geleitete Gruppen (Admin mit „alle“ alle)', async () => {
		expect(ok<GroupRef[]>(await call('leader', 'GET', '/manage/groups'))).toEqual([
			{ id: groupA, name: 'Sippe Falke' }
		]);
		const all = ok<GroupRef[]>(await call('admin', 'GET', '/manage/groups'));
		expect(all.map((g) => g.id).sort()).toEqual([groupA, groupB].sort());
		fail(await call('learner', 'GET', '/manage/groups'), 403, 'forbidden');
	});

	it('legt Einheiten und Pfade an, sortiert und ändert', async () => {
		unitA = ok<Unit>(
			await call('leader', 'POST', `/manage/groups/${groupA}/units`, { title: 'Knoten' }),
			201
		);
		const second = ok<Unit>(
			await call('leader', 'POST', `/manage/groups/${groupA}/units`, {
				title: 'Karte',
				description: 'Kompass'
			}),
			201
		);
		expect(second.position).toBe(1);
		const sorted = ok<Unit[]>(
			await call('leader', 'PUT', `/manage/groups/${groupA}/units/order`, {
				ids: [second.id, unitA.id]
			})
		);
		expect(sorted.map((u) => u.id)).toEqual([second.id, unitA.id]);
		fail(
			await call('leader', 'PUT', `/manage/groups/${groupA}/units/order`, { ids: [unitA.id] }),
			422,
			'validation_failed'
		);
		const renamed = ok<Unit>(
			await call('leader', 'PUT', `/units/${unitA.id}`, { title: 'Knotenkunde' })
		);
		expect(renamed.title).toBe('Knotenkunde');

		path = ok<PathSummary>(
			await call('leader', 'POST', `/units/${unitA.id}/paths`, {
				title: 'Grundknoten',
				published: true
			}),
			201
		);
		draft = ok<PathSummary>(
			await call('leader', 'POST', `/units/${unitA.id}/paths`, { title: 'Entwurf' }),
			201
		);
		expect(draft.published).toBe(false);
		const unit = ok<Unit>(
			await call('leader', 'PUT', `/units/${unitA.id}/paths/order`, { ids: [draft.id, path.id] })
		);
		expect(unit.paths.map((p) => p.id)).toEqual([draft.id, path.id]);

		const units = ok<Unit[]>(await call('leader', 'GET', `/manage/groups/${groupA}/units`));
		expect(units.find((u) => u.id === unitA.id)!.paths).toHaveLength(2);

		ok(await call('leader', 'DELETE', `/units/${second.id}`));
		fail(await call('leader', 'DELETE', `/units/${second.id}`), 404, 'not_found');
	});

	it('fremde Gruppe → 404', async () => {
		unitB = ok<Unit>(
			await call('admin', 'POST', `/manage/groups/${groupB}/units`, { title: 'Wolf' }),
			201
		);
		fail(await call('leader', 'GET', `/manage/groups/${groupB}/units`), 404, 'not_found');
		fail(
			await call('leader', 'POST', `/manage/groups/${groupB}/units`, { title: 'x' }),
			404,
			'not_found'
		);
		fail(await call('leader', 'PUT', `/units/${unitB.id}`, { title: 'x' }), 404, 'not_found');
		fail(
			await call('leader', 'POST', `/units/${unitB.id}/paths`, { title: 'x' }),
			404,
			'not_found'
		);
		const pB = ok<PathSummary>(
			await call('admin', 'POST', `/units/${unitB.id}/paths`, { title: 'Wolfspfad' }),
			201
		);
		fail(await call('leader', 'GET', `/paths/${pB.id}`), 404, 'not_found');
		fail(await call('leader', 'GET', `/paths/${pB.id}/progress`), 404, 'not_found');
		fail((await upload('leader', pB.id)) as Res, 404, 'not_found');
	});

	it('Bilder: hochladen, für Lernende ausliefern, fremde 404', async () => {
		const img = ok(await upload('leader', path.id), 201);
		expect(img.src).toBe(`/api/v1/modules/learning/images/${img.id}/web`);
		imageId = img.id;
		const res = await raw('leader', 'GET', `/images/${img.id}/thumb`);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('image/webp');
		expect((await raw('learner', 'GET', `/images/${img.id}/web`)).status).toBe(200);
		expect((await raw('outsider', 'GET', `/images/${img.id}/web`)).status).toBe(404);

		const extra = ok(await upload('leader', draft.id), 201);
		// Entwurf: Lernende sehen das Bild nicht
		expect((await raw('learner', 'GET', `/images/${extra.id}/web`)).status).toBe(404);
		ok(await call('leader', 'DELETE', `/images/${extra.id}`));
		expect((await raw('leader', 'GET', `/images/${extra.id}/web`)).status).toBe(404);
	});

	it('legt alle Aufgabentypen an und validiert', async () => {
		tasks.text = ok<ManageTask>(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'text',
				promptHtml: `<p onclick="x()">Welcher Knoten?</p><img data-image-id="${imageId}" alt="Bild"><script>bad()</script>`,
				answers: ['Kreuzknoten']
			}),
			201
		);
		expect(tasks.text.data.promptHtml).not.toMatch(/script|onclick/);
		expect(tasks.text.data.promptHtml).toContain(imageId);
		tasks.cloze = ok<ManageTask>(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'cloze',
				text: 'Der Kompass zeigt nach [[Norden]] und [[Süden|Sueden]].'
			}),
			201
		);
		tasks.math = ok<ManageTask>(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'math',
				value: 3.5,
				tolerance: 0.1,
				unit: 'km'
			}),
			201
		);
		tasks.match = ok<ManageTask>(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'match',
				pairs: [
					{ left: { kind: 'text', text: 'Rot' }, right: { kind: 'text', text: 'Stopp' } },
					{ left: { kind: 'image', imageId }, right: { kind: 'text', text: 'Bildpaar' } }
				]
			}),
			201
		);
		expect(tasks.match.position).toBe(3);

		// fremdes Bild, Lückentext ohne Lücke, zu wenige Paare
		fail(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'match',
				pairs: [
					{
						left: { kind: 'text', text: 'a' },
						right: { kind: 'image', imageId: crypto.randomUUID() }
					},
					{ left: { kind: 'text', text: 'b' }, right: { kind: 'text', text: 'c' } }
				]
			}),
			422,
			'validation_failed'
		);
		fail(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, {
				type: 'text',
				promptHtml: `<img data-image-id="${crypto.randomUUID()}" alt="">`,
				answers: ['x']
			}),
			422,
			'validation_failed'
		);
		fail(
			await call('leader', 'POST', `/paths/${path.id}/tasks`, { type: 'cloze', text: 'ohne' }),
			422,
			'validation_failed'
		);
		fail(
			await call('leader', 'POST', `/units/${unitA.id}/paths`, { title: '' }),
			422,
			'validation_failed'
		);

		const full = ok<ManagePath>(await call('leader', 'GET', `/paths/${path.id}`));
		expect(full.groupName).toBe('Sippe Falke');
		expect(full.tasks.map((t) => t.data.type)).toEqual(['text', 'cloze', 'math', 'match']);
		const ids = full.tasks.map((t) => t.id);
		const re = ok<ManagePath>(
			await call('leader', 'PUT', `/paths/${path.id}/tasks/order`, { ids: [...ids].reverse() })
		);
		expect(re.tasks[0]!.id).toBe(tasks.match.id);
		ok(await call('leader', 'PUT', `/paths/${path.id}/tasks/order`, { ids }));
		// noch verwendetes Bild lässt sich nicht löschen
		fail(await call('leader', 'DELETE', `/images/${imageId}`), 409, 'conflict');
	});
});

describe('Lernen', () => {
	it('Übersicht: nur veröffentlichte Pfade der eigenen Gruppen', async () => {
		const o = ok<LearnOverview>(await call('learner', 'GET', '/learn'));
		expect(o.members.map((m) => m.id)).toEqual([anna]);
		const units = o.members[0]!.groups.flatMap((g) => g.units);
		expect(units.flatMap((u) => u.paths.map((p) => p.id))).toEqual([path.id]);
		expect(units[0]!.paths[0]).toMatchObject({ taskCount: 4, doneCount: 0 });
		expect(ok<LearnOverview>(await call('outsider', 'GET', '/learn')).members).toEqual([]);
	});

	it('Pfad ohne Lösung; Entwurf, fremdes Mitglied und fremde Konten → 404', async () => {
		const res = await call<LearnPath>('learner', 'GET', `/learn/paths/${path.id}?member=${anna}`);
		const lp = ok(res);
		expect(lp.tasks).toHaveLength(4);
		const json = JSON.stringify(res.body);
		for (const secret of ['Kreuzknoten', 'Norden', 'Sueden', 'solution', '3.5']) {
			expect(json).not.toContain(secret);
		}
		fail(await call('learner', 'GET', `/learn/paths/${draft.id}?member=${anna}`), 404, 'not_found');
		fail(await call('learner', 'GET', `/learn/paths/${path.id}?member=${bert}`), 404, 'not_found');
		fail(await call('outsider', 'GET', `/learn/paths/${path.id}?member=${anna}`), 404, 'not_found');
	});

	it('prüft alle Aufgabentypen und zählt Versuche', async () => {
		const answer = (taskId: string, a: unknown) =>
			call<AnswerResult>('learner', 'POST', `/learn/tasks/${taskId}/answer`, {
				memberId: anna,
				answer: a
			});
		expect(ok(await answer(tasks.text!.id, { type: 'text', text: 'Stek' }), 201)).toEqual({
			correct: false,
			details: [false],
			tries: 1
		});
		expect(ok(await answer(tasks.text!.id, { type: 'text', text: ' kreuzKNOTEN ' }), 201)).toEqual({
			correct: true,
			details: [true],
			tries: 2
		});
		expect(
			ok(await answer(tasks.cloze!.id, { type: 'cloze', gaps: ['norden', 'Westen'] }), 201)
		).toMatchObject({ correct: false, details: [true, false] });
		expect(
			ok(await answer(tasks.cloze!.id, { type: 'cloze', gaps: ['Norden', 'sueden'] }), 201).correct
		).toBe(true);
		expect(ok(await answer(tasks.math!.id, { type: 'math', value: '3,45' }), 201).correct).toBe(
			true
		);

		const lp = ok<LearnPath>(
			await call('learner', 'GET', `/learn/paths/${path.id}?member=${anna}`)
		);
		const m = lp.tasks.find((t) => t.id === tasks.match!.id)!;
		if (m.content.type !== 'match') throw new Error('match erwartet');
		const rightOf = (text: string) =>
			m.content.type === 'match' &&
			m.content.right.find((s) => s.item.kind === 'text' && s.item.text === text)!.id;
		const [l0, l1] = m.content.left;
		const pairs = { [l0!.id]: rightOf('Stopp') as string, [l1!.id]: rightOf('Bildpaar') as string };
		expect(ok(await answer(m.id, { type: 'match', pairs }), 201)).toMatchObject({
			correct: true,
			details: [true, true]
		});
		const swapped = { [l0!.id]: pairs[l1!.id]!, [l1!.id]: pairs[l0!.id]! };
		expect(ok(await answer(m.id, { type: 'match', pairs: swapped }), 201).details).toEqual([
			false,
			false
		]);

		// gespeicherte Antwort mit neu berechneten Details
		const again = ok<LearnPath>(
			await call('learner', 'GET', `/learn/paths/${path.id}?member=${anna}`)
		);
		expect(again.tasks.find((t) => t.id === tasks.cloze!.id)!.answer).toMatchObject({
			correct: true,
			details: [true, true],
			tries: 2
		});
		fail(
			await call('learner', 'POST', `/learn/tasks/${tasks.text!.id}/answer`, {
				memberId: bert,
				answer: { type: 'text', text: 'x' }
			}),
			404,
			'not_found'
		);
		const o = ok<LearnOverview>(await call('learner', 'GET', '/learn'));
		expect(o.members[0]!.groups[0]!.units[0]!.paths[0]!.doneCount).toBe(3);
	});

	it('Fortschritt für die Leitung; Ändern einer Aufgabe löscht ihre Antworten', async () => {
		const p = ok<PathProgress>(await call('leader', 'GET', `/paths/${path.id}/progress`));
		expect(p.members.map((m) => m.name)).toEqual(['Anna Albrecht', 'Bert Berger']);
		expect(p.members[0]!.results[tasks.text!.id]).toEqual({ correct: true, tries: 2 });
		expect(p.members[1]!.results).toEqual({});

		const changed = ok<ManageTask>(
			await call('leader', 'PUT', `/tasks/${tasks.text!.id}`, {
				type: 'text',
				answers: ['Palstek']
			})
		);
		expect(changed.data).toMatchObject({ type: 'text', answers: ['Palstek'] });
		const after = ok<PathProgress>(await call('leader', 'GET', `/paths/${path.id}/progress`));
		expect(after.members[0]!.results[tasks.text!.id]).toBeUndefined();

		ok(await call('leader', 'DELETE', `/tasks/${tasks.math!.id}`));
		fail(await call('leader', 'DELETE', `/tasks/${tasks.math!.id}`), 404, 'not_found');
	});

	it('zurückgezogener Pfad ist für Lernende weg; Löschen entfernt alles', async () => {
		const updated = ok<ManagePath>(
			await call('leader', 'PUT', `/paths/${path.id}`, { title: 'Grundknoten', published: false })
		);
		expect(updated.published).toBe(false);
		fail(await call('learner', 'GET', `/learn/paths/${path.id}?member=${anna}`), 404, 'not_found');
		expect((await raw('learner', 'GET', `/images/${imageId}/web`)).status).toBe(404);

		ok(await call('leader', 'DELETE', `/paths/${path.id}`));
		fail(await call('leader', 'GET', `/paths/${path.id}`), 404, 'not_found');
		expect((await raw('leader', 'GET', `/images/${imageId}/web`)).status).toBe(404);
		const left = await core.database
			.forModule('learning')
			.transaction((tx) => tx.execute(sql`SELECT count(*)::int AS n FROM answers`));
		expect(JSON.stringify(left)).toContain('"n":0');
	});

	it('Modul deaktiviert → 404', async () => {
		await disableModule(admin, 'learning');
		expect((await call('learner', 'GET', '/learn')).status).toBe(404);
		await enableModule(admin, 'learning');
	});
});
