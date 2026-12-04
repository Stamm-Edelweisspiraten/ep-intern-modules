<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import { MAX_OPTIONS, MIN_OPTIONS } from '../../schemas';
	import ItemInput, { side, type Side } from './ItemInput.svelte';

	let {
		multiple = $bindable(),
		options = $bindable(),
		upload
	}: {
		multiple: boolean;
		options: { item: Side; correct: boolean }[];
		upload: (file: File) => Promise<string>;
	} = $props();
</script>

<div class="flex items-center gap-2">
	<Switch id="choice-multiple" bind:checked={multiple} />
	<Label for="choice-multiple">Mehrere richtige Antworten</Label>
</div>
<fieldset class="space-y-3">
	<legend class="text-sm font-medium">Antworten *</legend>
	<p class="text-xs text-muted-foreground">
		{MIN_OPTIONS} bis {MAX_OPTIONS} Antworten.
		{multiple ? 'Mindestens eine' : 'Genau eine'} als richtig markieren.
	</p>
	<ol class="space-y-3">
		{#each options as option, i (option)}
			<li class="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-start">
				<ItemInput bind:item={option.item} label={`Antwort ${i + 1}`} {upload} />
				<div class="flex items-center gap-2 sm:pt-9">
					{#if multiple}
						<Checkbox id={`choice-${i}-correct`} bind:checked={option.correct} />
					{:else}
						<input
							id={`choice-${i}-correct`}
							type="radio"
							name="choice-correct"
							class="size-4 accent-primary"
							checked={option.correct}
							onchange={() => options.forEach((o, j) => (o.correct = j === i))}
						/>
					{/if}
					<Label for={`choice-${i}-correct`}>richtig</Label>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="self-end sm:self-start"
					aria-label={`Antwort ${i + 1} entfernen`}
					disabled={options.length <= MIN_OPTIONS}
					onclick={() => options.splice(i, 1)}><Trash2 /></Button
				>
			</li>
		{/each}
	</ol>
	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={options.length >= MAX_OPTIONS}
		onclick={() => options.push({ item: side(), correct: false })}
		><Plus /> Antwort hinzufügen</Button
	>
</fieldset>
