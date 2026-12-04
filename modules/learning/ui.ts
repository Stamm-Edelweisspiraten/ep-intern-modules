import type { ModuleUi } from '$lib/sdk/types/module-ui';

export default {
	routes: {
		'': () => import('./pages/LearnPage.svelte'),
		manage: () => import('./pages/ManagePage.svelte'),
		'manage/paths/:id': () => import('./pages/PathEditorPage.svelte'),
		'manage/paths/:id/progress': () => import('./pages/ProgressPage.svelte'),
		'manage/paths/:id/preview': () => import('./pages/PreviewPage.svelte'),
		'paths/:id': () => import('./pages/PlayerPage.svelte')
	}
} satisfies ModuleUi;
