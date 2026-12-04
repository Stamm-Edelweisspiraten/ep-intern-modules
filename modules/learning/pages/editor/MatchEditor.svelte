<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { MAX_PAIRS, MIN_PAIRS } from '../../schemas';
	import ItemInput, { side, type Side } from './ItemInput.svelte';

	let {
		pairs = $bindable(),
		upload
	}: { pairs: { left: Side; right: Side }[]; upload: (file: File) => Promise<string> } = $props();
</script>

<fieldset class="space-y-3">
	<legend class="text-sm font-medium">Paare *</legend>
	<p class="text-xs text-muted-foreground">
		{MIN_PAIRS} bis {MAX_PAIRS} Paare. Die rechte Seite wird für die Lernenden gemischt.
	</p>
	<ol class="space-y-3">
		{#each pairs as pair, i (pair)}
			<li class="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-start">
				<ItemInput bind:item={pair.left} label={`Paar ${i + 1} links`} {upload} />
				<ItemInput bind:item={pair.right} label={`Paar ${i + 1} rechts`} {upload} />
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="self-end sm:self-start"
					aria-label={`Paar ${i + 1} entfernen`}
					disabled={pairs.length <= MIN_PAIRS}
					onclick={() => pairs.splice(i, 1)}><Trash2 /></Button
				>
			</li>
		{/each}
	</ol>
	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={pairs.length >= MAX_PAIRS}
		onclick={() => pairs.push({ left: side(), right: side() })}><Plus /> Paar hinzufügen</Button
	>
</fieldset>
