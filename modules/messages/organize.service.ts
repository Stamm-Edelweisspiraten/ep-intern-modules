/**
 * Kategorien (farbige Status wie „In Bearbeitung“, für alle Postfächer gleich; ändern mit `messages.inbox.manage`)
 * und Entwürfe (je Person, Formularstand ohne neu hochgeladene Anhänge).
 */
import { sql } from 'drizzle-orm';
import { errors, inList, moduleDb, type RequestContext, rowsOf, toIso } from '$lib/sdk/server';
import { type InboxCategory, MAX_CATEGORIES, type MessageDraft, MODULE_ID } from './schemas';

const mdb = () => moduleDb(MODULE_ID);
/** Höchstens so viele Entwürfe je Person */
const MAX_DRAFTS = 100;

export async function listCategories(): Promise<InboxCategory[]> {
	const rows = await mdb().transaction((tx) =>
		rowsOf(tx, sql`SELECT id, name, color FROM inbox_categories ORDER BY position, lower(name)`)
	);
	return rows.map((r) => ({ id: String(r.id), name: String(r.name), color: String(r.color) }));
}

/** Liste ersetzen: Reihenfolge = Position; entfernte Kategorien verschwinden auch von den Mails */
export async function saveCategories(input: {
	categories: { id?: string; name: string; color: string }[];
}): Promise<InboxCategory[]> {
	const names = input.categories.map((c) => c.name.toLowerCase());
	if (new Set(names).size !== names.length) throw errors.conflict('Jeder Name nur einmal');
	await mdb().transaction(async (tx) => {
		const keep: string[] = [];
		for (const [i, c] of input.categories.entries()) {
			const id = c.id ?? crypto.randomUUID();
			keep.push(id);
			await tx.execute(
				sql`INSERT INTO inbox_categories (id, name, color, position) VALUES (${id}, ${c.name}, ${c.color}, ${i})
					ON CONFLICT (id) DO UPDATE SET name = excluded.name, color = excluded.color, position = excluded.position`
			);
		}
		const gone = keep.length ? sql`id NOT IN (${inList(keep)})` : sql`true`;
		await tx.execute(
			sql`UPDATE inbox_messages SET category_id = NULL
				WHERE category_id IN (SELECT id FROM inbox_categories WHERE ${gone})`
		);
		await tx.execute(sql`DELETE FROM inbox_categories WHERE ${gone}`);
		const [c] = await rowsOf(tx, sql`SELECT count(*)::int AS n FROM inbox_categories`);
		if (Number(c?.n ?? 0) > MAX_CATEGORIES)
			throw errors.conflict(`Höchstens ${MAX_CATEGORIES} Kategorien`);
	});
	return listCategories();
}

// --- Entwürfe ------------------------------------------------------------------------------------

const draftOf = (r: Record<string, unknown>): MessageDraft => ({
	id: String(r.id),
	subject: String(r.subject ?? ''),
	data: (typeof r.data === 'string' ? JSON.parse(r.data) : r.data) as Record<string, unknown>,
	updatedAt: toIso(r.updated_at)
});

export async function listDrafts(ctx: RequestContext): Promise<MessageDraft[]> {
	const rows = await mdb().transaction((tx) =>
		rowsOf(
			tx,
			sql`SELECT id, subject, data, updated_at FROM message_drafts
				WHERE user_id = ${ctx.userId ?? ''} ORDER BY updated_at DESC`
		)
	);
	return rows.map(draftOf);
}

export async function countDrafts(ctx: RequestContext): Promise<number> {
	const [r] = await mdb().transaction((tx) =>
		rowsOf(
			tx,
			sql`SELECT count(*)::int AS n FROM message_drafts WHERE user_id = ${ctx.userId ?? ''}`
		)
	);
	return Number(r?.n ?? 0);
}

export async function getDraft(ctx: RequestContext, id: string): Promise<MessageDraft> {
	const [r] = await mdb().transaction((tx) =>
		rowsOf(
			tx,
			sql`SELECT id, subject, data, updated_at FROM message_drafts
				WHERE id = ${id} AND user_id = ${ctx.userId ?? ''}`
		)
	);
	if (!r) throw errors.notFound('Entwurf nicht gefunden');
	return draftOf(r);
}

/** Entwurf anlegen (`id` fehlt) oder den eigenen aktualisieren */
export async function saveDraft(
	ctx: RequestContext,
	id: string | null,
	input: { subject: string; data: Record<string, unknown> }
): Promise<MessageDraft> {
	const userId = ctx.userId ?? '';
	const draftId = id ?? crypto.randomUUID();
	const row = await mdb().transaction(async (tx) => {
		if (!id) {
			const [c] = await rowsOf(
				tx,
				sql`SELECT count(*)::int AS n FROM message_drafts WHERE user_id = ${userId}`
			);
			if (Number(c?.n ?? 0) >= MAX_DRAFTS) {
				throw errors.conflict(`Höchstens ${MAX_DRAFTS} Entwürfe – bitte alte löschen`);
			}
			const [r] = await rowsOf(
				tx,
				sql`INSERT INTO message_drafts (id, user_id, subject, data)
					VALUES (${draftId}, ${userId}, ${input.subject}, ${JSON.stringify(input.data)}::jsonb)
					RETURNING id, subject, data, updated_at`
			);
			return r;
		}
		const [r] = await rowsOf(
			tx,
			sql`UPDATE message_drafts SET subject = ${input.subject}, data = ${JSON.stringify(input.data)}::jsonb,
					updated_at = now()
				WHERE id = ${draftId} AND user_id = ${userId}
				RETURNING id, subject, data, updated_at`
		);
		return r;
	});
	if (!row) throw errors.notFound('Entwurf nicht gefunden');
	return draftOf(row);
}

export async function deleteDraft(ctx: RequestContext, id: string): Promise<{ deleted: true }> {
	await mdb().transaction((tx) =>
		tx.execute(sql`DELETE FROM message_drafts WHERE id = ${id} AND user_id = ${ctx.userId ?? ''}`)
	);
	return { deleted: true };
}
