<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { MAX_CATEGORIES, MAX_CATEGORY_ITEMS, MAX_TITLE, MIN_CATEGORIES } from '../../schemas';
	import ItemInput, { side, type Side } from './ItemInput.svelte';

	let {
		categories = $bindable(),
		upload
	}: {
		categories: { name: string; items: Side[] }[];
		upload: (file: File) => Promise<string>;
	} = $props();

	const total = $derived(categories.reduce((n, c) => n + c.items.length, 0));
</script>

<fieldset class="space-y-3">
	<legend class="text-sm font-medium">Kategorien *</legend>
	<p class="text-xs text-muted-foreground">
		{MIN_CATEGORIES} bis {MAX_CATEGORIES} Kategorien, insgesamt 2 bis {MAX_CATEGORY_ITEMS} Elemente (jetzt
		{total}). Lernende sehen alle Elemente gemischt.
	</p>
	<ol class="space-y-3">
		{#each categories as category, i (category)}
			<li class="space-y-3 rounded-md border p-3">
				<div class="flex items-end gap-2">
					<div class="min-w-0 flex-1 space-y-1.5">
						<Label for={`category-${i}`}>Kategorie {i + 1}</Label>
						<Input id={`category-${i}`} bind:value={category.name} maxlength={MAX_TITLE} />
					</div>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Kategorie ${i + 1} entfernen`}
						disabled={categories.length <= MIN_CATEGORIES}
						onclick={() => categories.splice(i, 1)}><Trash2 /></Button
					>
				</div>
				<ul class="space-y-2 border-l-2 pl-3">
					{#each category.items as item, j (item)}
						<li class="flex items-start gap-2">
							<ItemInput
								bind:item={category.items[j]!}
								label={`Kategorie ${i + 1}, Element ${j + 1}`}
								{upload}
								legend={false}
							/>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label={`Kategorie ${i + 1}, Element ${j + 1} entfernen`}
								onclick={() => category.items.splice(j, 1)}><Trash2 /></Button
							>
						</li>
					{/each}
				</ul>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={total >= MAX_CATEGORY_ITEMS}
					onclick={() => category.items.push(side())}><Plus /> Element hinzufügen</Button
				>
			</li>
		{/each}
	</ol>
	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={categories.length >= MAX_CATEGORIES}
		onclick={() => categories.push({ name: '', items: [side()] })}
		><Plus /> Kategorie hinzufügen</Button
	>
</fieldset>
