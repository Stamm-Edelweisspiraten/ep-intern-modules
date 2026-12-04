<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { MAX_ORDER_ITEMS, MIN_ORDER_ITEMS } from '../../schemas';
	import { moved } from '../manage';
	import ItemInput, { side, type Side } from './ItemInput.svelte';

	let { items = $bindable(), upload }: { items: Side[]; upload: (file: File) => Promise<string> } =
		$props();
</script>

<fieldset class="space-y-3">
	<legend class="text-sm font-medium">Elemente *</legend>
	<p class="text-xs text-muted-foreground">
		In der richtigen Reihenfolge eingeben – Lernende sehen sie gemischt. {MIN_ORDER_ITEMS} bis
		{MAX_ORDER_ITEMS} Elemente.
	</p>
	<ol class="space-y-3">
		{#each items as item, i (item)}
			<li class="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-start">
				<span class="text-sm font-medium tabular-nums sm:pt-1">{i + 1}.</span>
				<ItemInput bind:item={items[i]!} label={`Element ${i + 1}`} {upload} legend={false} />
				<div class="flex shrink-0 gap-1 self-end sm:self-start">
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Element ${i + 1} nach oben`}
						disabled={i === 0}
						onclick={() => (items = moved(items, i, i - 1))}><ArrowUp /></Button
					>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Element ${i + 1} nach unten`}
						disabled={i === items.length - 1}
						onclick={() => (items = moved(items, i, i + 1))}><ArrowDown /></Button
					>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Element ${i + 1} entfernen`}
						disabled={items.length <= MIN_ORDER_ITEMS}
						onclick={() => items.splice(i, 1)}><Trash2 /></Button
					>
				</div>
			</li>
		{/each}
	</ol>
	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={items.length >= MAX_ORDER_ITEMS}
		onclick={() => items.push(side())}><Plus /> Element hinzufügen</Button
	>
</fieldset>
