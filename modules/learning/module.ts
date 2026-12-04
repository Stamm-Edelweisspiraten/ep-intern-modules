import { defineModule, manifestFromPackage } from '$lib/sdk/server';
import pkg from './atrium-module.json';
import { PERM } from './schemas';
import { manageEndpoints } from './manage.endpoints';
import { learnEndpoints } from './learn.endpoints';
import { imagesEndpoints } from './images.endpoints';
import { onMemberDeleted, resetAreas } from './privacy';
import m0001 from './migrations/0001_init.sql?raw';
import m0002 from './migrations/0002_task_types.sql?raw';

export default defineModule({
	package: pkg,
	manifest: {
		// Kennung, Name, Beschreibung, Version, Abhängigkeiten: atrium-module.json
		...manifestFromPackage(pkg),
		permissions: [PERM.contentWrite, PERM.contentAll, PERM.pathLearn],
		permissionDescriptions: {
			[PERM.contentWrite]:
				'Einheiten, Lernpfade und Aufgaben der eigenen (geleiteten) Gruppen anlegen und den Fortschritt sehen',
			[PERM.contentAll]: 'Lernpfade aller Gruppen verwalten (zusätzlich zu „verwalten“)',
			[PERM.pathLearn]:
				'Veröffentlichte Lernpfade der Gruppen eigener bzw. verknüpfter Mitglieder bearbeiten'
		},
		defaultRoleGrants: {
			Gruppenleitung: [PERM.contentWrite, PERM.pathLearn],
			Mitglied: [PERM.pathLearn]
		},
		navigation: [
			{
				label: 'Lernen',
				icon: 'presentation',
				path: '/modules/learning',
				anyPermission: [PERM.pathLearn, PERM.contentWrite],
				order: 55
			}
		]
	},
	migrations: [
		{ name: '0001_init', sql: m0001 },
		{ name: '0002_task_types', sql: m0002 }
	],
	resetAreas,
	onMemberDeleted,
	// Reihenfolge: erster Treffer gewinnt (feste Pfade vor `:id`)
	endpoints: [...learnEndpoints, ...imagesEndpoints, ...manageEndpoints]
});
