/** Datenschutz und Admin-Reset im Modul `learning`: Antworten gehören zu Mitgliedern. */
import { sql } from 'drizzle-orm';
import { inList, type ModuleDefinition, type ResetArea } from '$lib/sdk/server';

export const onMemberDeleted: ModuleDefinition['onMemberDeleted'] = async (tx, { memberIds }) => {
	if (!memberIds.length) return;
	await tx.execute(sql`DELETE FROM answers WHERE member_id IN (${inList(memberIds)})`);
};

export const resetAreas: ResetArea[] = [
	{
		id: 'all',
		label: 'Alle Lerninhalte',
		description:
			'Löscht alle Einheiten, Lernpfade, Aufgaben, Bilder (auch die Dateien) und Antworten der Mitglieder.',
		// Kind vor Eltern
		tables: ['answers', 'images', 'tasks', 'paths', 'units'],
		storagePrefixes: 'all'
	}
];
