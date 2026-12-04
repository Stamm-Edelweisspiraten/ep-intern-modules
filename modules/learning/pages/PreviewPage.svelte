<script lang="ts">
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
	import PlayerPage from './PlayerPage.svelte';

	let props: ModulePageProps = $props();
</script>

<PlayerPage {...props} preview />
