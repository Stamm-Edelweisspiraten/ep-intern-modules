/**
 * Zugriff im Modul `learning`. Verwalten: Gruppen, die das Konto leitet (mit `learning.content.all` alle Gruppen).
 * Lernen: verknüpfte Mitglieder sehen veröffentlichte Pfade ihrer Gruppen. Fremdes → 404 (Existenz nicht verraten).
 * `manageableGroups`/`linkedMember` rufen `members` auf – nur AUSSERHALB von Transaktionen (PGlite).
 */
import { sql } from 'drizzle-orm';
import { core, errors, rowsOf, type RequestContext, type Tx } from '$lib/sdk/server';
import type { LinkedMemberData, MembersService } from '$modules/members/contract';
import { MODULE_ID, PERM, type GroupRef } from './schemas';

export const membersService = () => core.modules.use<MembersService>('members', MODULE_ID);

export const notFound = () => errors.notFound('Nicht gefunden');

/** Gruppen, deren Inhalte das Konto verwalten darf (leer ohne `learning.content.write`) */
export async function manageableGroups(ctx: RequestContext): Promise<GroupRef[]> {
	if (!core.permissions.has(ctx, PERM.contentWrite)) return [];
	const svc = await membersService();
	const list = core.permissions.has(ctx, PERM.contentAll)
		? await svc.listGroups()
		: await svc.listLedGroups(ctx);
	return list.map((g) => ({ id: g.id, name: g.name }));
}

/** Gruppe muss verwaltbar sein, sonst 404 */
export function requireGroup(groups: GroupRef[], groupId: string): GroupRef {
	const g = groups.find((x) => x.id === groupId);
	if (!g) throw notFound();
	return g;
}

const SCOPE_SQL = {
	unit: (id: string) => sql`SELECT group_id FROM units WHERE id = ${id}`,
	path: (id: string) =>
		sql`SELECT u.group_id FROM paths p JOIN units u ON u.id = p.unit_id WHERE p.id = ${id}`,
	task: (id: string) =>
		sql`SELECT u.group_id FROM tasks t JOIN paths p ON p.id = t.path_id JOIN units u ON u.id = p.unit_id
			WHERE t.id = ${id}`,
	image: (id: string) =>
		sql`SELECT u.group_id FROM images i JOIN paths p ON p.id = i.path_id JOIN units u ON u.id = p.unit_id
			WHERE i.id = ${id}`
};

/** Einheit/Pfad/Aufgabe/Bild laden; fehlt oder gehört zu keiner verwaltbaren Gruppe → 404 */
export async function requireManaged(
	tx: Tx,
	groups: GroupRef[],
	kind: keyof typeof SCOPE_SQL,
	id: string
): Promise<GroupRef> {
	const [r] = await rowsOf(tx, SCOPE_SQL[kind](id));
	if (!r) throw notFound();
	return requireGroup(groups, String(r.group_id));
}

/** Mit dem Konto verknüpftes Mitglied, sonst 404 */
export async function linkedMember(
	ctx: RequestContext,
	memberId: string
): Promise<LinkedMemberData> {
	const list = await (await membersService()).listLinkedMembers(ctx);
	const m = list.find((x) => x.id === memberId);
	if (!m) throw notFound();
	return m;
}

/** Lernende dürfen nur veröffentlichte Pfade der Gruppen des Mitglieds sehen */
export function requireLearnable(
	member: Pick<LinkedMemberData, 'groups'>,
	row: Record<string, unknown>
): void {
	if (row.published !== true || !member.groups.some((g) => g.id === String(row.group_id))) {
		throw notFound();
	}
}

export const memberName = (m: { firstName: string; lastName: string }) =>
	`${m.firstName} ${m.lastName}`.trim();

/** jsonb-Spalte (je nach Treiber schon Objekt oder noch Text) */
export const jsonOf = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : (v as T));
