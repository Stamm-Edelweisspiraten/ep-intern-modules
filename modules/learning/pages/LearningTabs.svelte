<script lang="ts">
	import { page } from '$app/state';
	import { can } from '$lib/sdk/client';
	import { LinkTabs } from '$lib/components/layout';
	import { BASE, PERM } from '../schemas';

	// `active` nur zur Lesbarkeit der Aufrufer: LinkTabs markiert den Reiter selbst nach der URL
	const { active: _active }: { active: 'learn' | 'manage' } = $props();

	const permissions = $derived((page.data.permissions ?? []) as string[]);
	const tabs = $derived([
		{ label: 'Lernen', href: BASE },
		...(can(permissions, PERM.contentWrite) ? [{ label: 'Verwalten', href: `${BASE}/manage` }] : [])
	]);
</script>

{#if tabs.length > 1}
	<LinkTabs {tabs} label="Bereiche der Lernpfade" />
{/if}
