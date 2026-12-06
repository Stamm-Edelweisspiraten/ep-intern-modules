import { sql } from 'drizzle-orm';
import type { FieldDefinition } from '$lib/forms';
import {
	type ApiEndpoint,
	core,
	errors,
	moduleDb,
	type RequestContext,
	rowsOf,
	type Tx,
	toIso
} from '$lib/sdk/server';
import type { MembersService } from '$modules/members/contract';
import type { ParticipantPayment, TreasuryService } from '$modules/treasury/contract';
import { requireAccess } from './access';
import { answerEntries } from './form-support';
import { canSeeHealth, encryptHealthText, readHealthFor } from './health';
import {
	idParams,
	MODULE_ID,
	type Participant,
	type ParticipantBulkInput,
	type ParticipantInput,
	type ParticipantRole,
	participantBulkInput,
	participantInput,
	participantParams
} from './schemas';
import { effectiveSubsidyEligible } from './subsidy-eligibility';

const TAGS = ['Modul: actions'];

const COLUMNS = sql`id, action_id, contact_email, member_id, name, group_label, to_char(birth_date, 'YYYY-MM-DD') AS birth_date,
	bremen_resident, role, juleica, subsidy_eligible, diet, allergies, notes, answers, health_answers, source, created_at, updated_at`;

/** Zahlstand aus der Kasse; `null`, wenn die Kasse nicht aktiv bzw. nicht erreichbar ist. */
async function loadPayments(actionId: string): Promise<Map<string, ParticipantPayment> | null> {
	const svc = await core.modules.useOptional<TreasuryService>('treasury', MODULE_ID);
	if (!svc) return null;
	try {
		return new Map((await svc.participantPayments(actionId)).map((p) => [p.participantId, p]));
	} catch (e) {
		console.error('[actions] Kasse nicht erreichbar:', e);
		return null;
	}
}
const str = (v: unknown): string | null => (v == null ? null : String(v));

/** `fields` (Formularfelder) gesetzt → auch die Antworten auf Zusatzfelder (Liste) */
function toParticipant(
	r: Record<string, unknown>,
	startsOn: string,
	ctx: RequestContext,
	fields?: FieldDefinition[]
): Participant {
	// Gesundheitsdaten nur mit Sonderrecht (sonst `null` + `healthHidden`), gespeichert verschlüsselt
	const health = readHealthFor(ctx, r, fields);
	const birthDate = str(r.birth_date);
	const bremenResident = r.bremen_resident == null ? null : Boolean(r.bremen_resident);
	const subsidyEligible = r.subsidy_eligible == null ? null : Boolean(r.subsidy_eligible);
	return {
		id: String(r.id),
		actionId: String(r.action_id),
		contactEmail: str(r.contact_email),
		memberId: str(r.member_id),
		name: String(r.name),
		groupLabel: str(r.group_label),
		birthDate: str(r.birth_date),
		bremenResident: r.bremen_resident == null ? null : Boolean(r.bremen_resident),
		role: String(r.role) as ParticipantRole,
		juleica: Boolean(r.juleica),
		subsidyEligible,
		subsidyEffective: effectiveSubsidyEligible(
			{
				id: String(r.id),
				name: String(r.name),
				role: String(r.role) as ParticipantRole,
				birthDate,
				bremenResident,
				juleica: Boolean(r.juleica),
				subsidyEligible
			},
			startsOn
		),
		diet: health.diet,
		allergies: health.allergies,
		notes: health.notes,
		...(health.hidden ? { healthHidden: true } : {}),
		...(fields ? { answers: answerEntries(health.answers, fields) } : {}),
		source: String(r.source) === 'link' ? 'link' : 'manual',
		createdAt: toIso(r.created_at),
		updatedAt: toIso(r.updated_at)
	};
}

async function startsOnOf(tx: Tx, actionId: string): Promise<string> {
	const [r] = await rowsOf(
		tx,
		sql`SELECT to_char(starts_on, 'YYYY-MM-DD') AS starts_on FROM actions WHERE id = ${actionId}`
	);
	return String(r?.starts_on ?? '');
}

async function loadOne(
	tx: Tx,
	ctx: RequestContext,
	actionId: string,
	participantId: string
): Promise<Participant> {
	const [row] = await rowsOf(
		tx,
		sql`SELECT ${COLUMNS} FROM action_participants WHERE id = ${participantId} AND action_id = ${actionId}`
	);
	if (!row) throw errors.notFound('Teilnehmer*in nicht gefunden');
	return toParticipant(row, await startsOnOf(tx, actionId), ctx);
}

export const participantEndpoints: ApiEndpoint[] = [
	{
		method: 'GET',
		path: '/actions/:id/participants',
		summary: 'Teilnehmende einer Aktion auflisten',
		tags: TAGS,
		permission: 'actions.action.view',
		params: idParams,
		handler: async ({ ctx, params }) => {
			const id = (params as { id: string }).id;
			const list = await moduleDb(MODULE_ID).transaction(async (tx) => {
				await requireAccess(tx, ctx, id, 'read');
				const rows = await rowsOf(
					tx,
					sql`SELECT ${COLUMNS} FROM action_participants WHERE action_id = ${id}
						ORDER BY created_at, name`
				);
				const startsOn = await startsOnOf(tx, id);
				const [form] = await rowsOf(
					tx,
					sql`SELECT definition FROM action_forms WHERE action_id = ${id}`
				);
				const def = form?.definition;
				const parsed = (typeof def === 'string' ? JSON.parse(def) : def) as
					| { fields?: FieldDefinition[] }
					| undefined;
				const fields = Array.isArray(parsed?.fields) ? parsed.fields : [];
				return rows.map((r) => toParticipant(r, startsOn, ctx, fields));
			});
			// Kasse erst nach der Transaktion (PGlite: keine verschachtelten Modul-Transaktionen)
			const payments = await loadPayments(id);
			if (!payments) return list;
			return list.map((p) => ({ ...p, payment: payments.get(p.id) ?? null }));
		}
	} as ApiEndpoint,
	{
		method: 'POST',
		path: '/actions/:id/participants',
		summary: 'Teilnehmer*in hinzufügen',
		tags: TAGS,
		permission: 'actions.action.view',
		params: idParams,
		body: participantInput,
		handler: async ({ ctx, params, body }) => {
			const id = (params as { id: string }).id;
			const input = body as ParticipantInput;
			const memberId = input.memberId ?? null;
			if (memberId) {
				// Übernahme aus der Mitgliederdatenbank: Recht + Existenz VOR der Transaktion (Dienst `members`)
				if (!core.permissions.has(ctx, 'members.member.view')) {
					throw errors.forbidden('Keine Berechtigung, Mitglieder zu sehen');
				}
				const svc = await core.modules.use<MembersService>('members', MODULE_ID);
				const [found] = await svc.searchMembers({ ids: [memberId], limit: 1 });
				if (!found) throw errors.notFound('Mitglied nicht gefunden');
			}
			const participant = await moduleDb(MODULE_ID).transaction(async (tx) => {
				await requireAccess(tx, ctx, id, 'edit');
				if (memberId) {
					const [dup] = await rowsOf(
						tx,
						sql`SELECT 1 FROM action_participants WHERE action_id = ${id} AND member_id = ${memberId}`
					);
					if (dup) throw errors.conflict('Dieses Mitglied ist bereits angemeldet');
				}
				const pid = crypto.randomUUID();
				await tx.execute(
					sql`INSERT INTO action_participants (id, action_id, member_id, name, group_label, birth_date,
							bremen_resident, role, juleica, diet, allergies, notes, source)
						VALUES (${pid}, ${id}, ${memberId}, ${input.name}, ${input.groupLabel}, ${input.birthDate},
							${input.bremenResident}, ${input.role}, ${input.juleica}, ${encryptHealthText(input.diet)},
							${encryptHealthText(input.allergies)}, ${encryptHealthText(input.notes)}, 'manual')`
				);
				if (input.subsidyEligible != null) {
					await tx.execute(
						sql`UPDATE action_participants SET subsidy_eligible = ${input.subsidyEligible}
							WHERE id = ${pid}`
					);
				}
				return loadOne(tx, ctx, id, pid);
			});
			await core.audit.logFromContext(ctx, 'actions.participant.created', {
				target: participant.id,
				// Keine Namen im Audit (Issue #26): die ID in `target` genügt
				metadata: { actionId: id, role: participant.role, fromMember: memberId !== null }
			});
			return participant;
		}
	} as ApiEndpoint,
	{
		method: 'PATCH',
		path: '/actions/:id/participants',
		summary: 'Mehrere Teilnehmende auf einmal ändern (Zuschuss, Rolle)',
		description:
			'Setzt für alle `ids` die angegebenen Felder (`subsidyEligible`: true/false/null = automatisch, ' +
			'`role`). Alle IDs müssen zu dieser Aktion gehören, sonst 404 und es wird nichts geändert.',
		tags: TAGS,
		permission: 'actions.action.view',
		params: idParams,
		body: participantBulkInput,
		handler: async ({ ctx, params, body }) => {
			const id = (params as { id: string }).id;
			const input = body as ParticipantBulkInput;
			const ids = [...new Set(input.ids)];
			const updated = await moduleDb(MODULE_ID).transaction(async (tx) => {
				await requireAccess(tx, ctx, id, 'edit');
				const idList = sql.join(
					ids.map((v) => sql`${v}`),
					sql`, `
				);
				const found = await rowsOf(
					tx,
					sql`SELECT id FROM action_participants WHERE action_id = ${id} AND id IN (${idList})
						FOR UPDATE`
				);
				// Fremde oder unbekannte IDs: alles oder nichts (Existenz anderer Aktionen nicht verraten)
				if (found.length !== ids.length) throw errors.notFound('Teilnehmer*in nicht gefunden');
				const sets = [];
				if (input.subsidyEligible !== undefined) {
					sets.push(sql`subsidy_eligible = ${input.subsidyEligible}`);
				}
				if (input.role !== undefined) sets.push(sql`role = ${input.role}`);
				sets.push(sql`updated_at = now()`);
				await tx.execute(
					sql`UPDATE action_participants SET ${sql.join(sets, sql`, `)}
						WHERE action_id = ${id} AND id IN (${idList})`
				);
				return found.length;
			});
			const fields = [
				...(input.subsidyEligible !== undefined ? ['subsidyEligible'] : []),
				...(input.role !== undefined ? ['role'] : [])
			];
			await core.audit.logFromContext(ctx, 'actions.participant.bulk_updated', {
				target: id,
				metadata: {
					actionId: id,
					count: updated,
					fields,
					...(input.subsidyEligible !== undefined
						? { subsidyEligible: input.subsidyEligible }
						: {}),
					...(input.role !== undefined ? { role: input.role } : {})
				}
			});
			return { updated };
		}
	} as ApiEndpoint,
	{
		method: 'PUT',
		path: '/actions/:id/participants/:participantId',
		summary: 'Teilnehmer*in ändern',
		tags: TAGS,
		permission: 'actions.action.view',
		params: participantParams,
		body: participantInput,
		handler: async ({ ctx, params, body }) => {
			const { id, participantId } = params as { id: string; participantId: string };
			const input = body as ParticipantInput;
			const participant = await moduleDb(MODULE_ID).transaction(async (tx) => {
				await requireAccess(tx, ctx, id, 'edit');
				await loadOne(tx, ctx, id, participantId);
				// Ohne Sonderrecht sieht die Person die Gesundheitsfelder nicht – sie bleiben unverändert
				const health = canSeeHealth(ctx)
					? sql`, diet = ${encryptHealthText(input.diet)},
							allergies = ${encryptHealthText(input.allergies)},
							notes = ${encryptHealthText(input.notes)}`
					: sql``;
				await tx.execute(
					sql`UPDATE action_participants SET name = ${input.name}, group_label = ${input.groupLabel},
							birth_date = ${input.birthDate}, bremen_resident = ${input.bremenResident},
							role = ${input.role}, juleica = ${input.juleica}${health}, updated_at = now()
						WHERE id = ${participantId} AND action_id = ${id}`
				);
				if (input.subsidyEligible !== undefined) {
					await tx.execute(
						sql`UPDATE action_participants SET subsidy_eligible = ${input.subsidyEligible}
							WHERE id = ${participantId} AND action_id = ${id}`
					);
				}
				return loadOne(tx, ctx, id, participantId);
			});
			await core.audit.logFromContext(ctx, 'actions.participant.updated', {
				target: participant.id,
				// Keine Namen im Audit (Issue #26): die ID in `target` genügt
				metadata: { actionId: id, role: participant.role }
			});
			return participant;
		}
	} as ApiEndpoint,
	{
		method: 'DELETE',
		path: '/actions/:id/participants/:participantId',
		summary: 'Teilnehmer*in entfernen',
		tags: TAGS,
		permission: 'actions.action.view',
		params: participantParams,
		handler: async ({ ctx, params }) => {
			const { id, participantId } = params as { id: string; participantId: string };
			const role = await moduleDb(MODULE_ID).transaction(async (tx) => {
				await requireAccess(tx, ctx, id, 'edit');
				const existing = await loadOne(tx, ctx, id, participantId);
				await tx.execute(
					sql`DELETE FROM action_participants WHERE id = ${participantId} AND action_id = ${id}`
				);
				return existing.role;
			});
			await core.audit.logFromContext(ctx, 'actions.participant.deleted', {
				target: participantId,
				metadata: { actionId: id, role }
			});
			return { id: participantId };
		}
	} as ApiEndpoint
];
