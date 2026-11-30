import type { ModuleUi } from '$lib/sdk/types/module-ui';

export default {
	routes: {
		'': () => import('./pages/InboxPage.svelte'),
		sent: () => import('./pages/HistoryPage.svelte'),
		new: () => import('./pages/ComposePage.svelte'),
		admin: () => import('./pages/MailboxAdminPage.svelte'),
		'inbox/:id': () => import('./pages/InboxMessagePage.svelte'),
		':id': () => import('./pages/MessageDetailPage.svelte')
	},
	// Posteingang wie ein Mailprogramm: volle Höhe und Breite, eigene Spalten
	fullBleedRoutes: ['']
} satisfies ModuleUi;
