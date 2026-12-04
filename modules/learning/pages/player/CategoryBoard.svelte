<script lang="ts">
	// Kategorien: Karten aus dem Stapel in Kategorie-Felder ziehen (HTML5 Drag & Drop) oder Tippen:
	// Karte antippen = auswählen, Kategorie antippen = ablegen. Jede Kategorie nimmt beliebig viele Karten.
	import Check from '@lucide/svelte/icons/check';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import X from '@lucide/svelte/icons/x';
	import { Button } from '$lib/components/ui/button';
	import { cn } from '$lib/utils';
	import type { AnswerResult, LearnerContent, MatchSlot } from '../../schemas';
	import SlotItem, { slotLabel } from './SlotItem.svelte';

	let {
		content,
		value = $bindable({}),
		result
	}: {
		content: Extract<LearnerContent, { type: 'categorize' }>;
		value: Record<string, string>;
		result: AnswerResult | null;
	} = $props();

	let selected = $state<string | null>(null);
	let dragId = $state<string | null>(null);
	let over = $state<string | null>(null);
	let live = $state('');

	const locked = $derived(!!result);
	const catIds = $derived(new Set(content.categories.map((c) => c.id)));
	const pool = $derived(content.items.filter((s) => !catIds.has(value[s.id] ?? '')));
	const itemIndex = (id: string) => content.items.findIndex((s) => s.id === id);

	function place(itemId: string, catId: string | null) {
		const n = itemIndex(itemId);
		if (n < 0) return;
		const next = { ...value };
		if (catId) next[itemId] = catId;
		else delete next[itemId];
		value = next;
		const name = slotLabel(content.items[n]!.item, n);
		const cat = content.categories.find((c) => c.id === catId);
		live = cat ? `${name} zu ${cat.name} gelegt` : `${name} zurückgelegt`;
	}

	function tapCategory(catId: string) {
		if (locked || !selected) return;
		place(selected, catId);
		selected = null;
	}

	function onDragStart(e: DragEvent, id: string) {
		if (locked) return e.preventDefault();
		dragId = id;
		selected = null;
		e.dataTransfer?.setData('text/plain', id);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}

	function onDragOver(e: DragEvent, target: string) {
		if (!dragId) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		over = target;
	}

	function onDrop(e: DragEvent, catId: string | null) {
		e.preventDefault();
		const id = dragId ?? e.dataTransfer?.getData('text/plain');
		dragId = null;
		over = null;
		if (id) place(id, catId);
	}

	function reset() {
		value = {};
		selected = null;
		live = 'Alle Karten zurückgelegt';
	}
</script>

{#snippet card(slot: MatchSlot)}
	{@const n = itemIndex(slot.id)}
	{@const ok = result?.details[n]}
	{@const inCat = catIds.has(value[slot.id] ?? '')}
	<button
		type="button"
		class={cn(
			'focus-ring relative flex min-h-12 max-w-full items-center justify-center rounded-md border bg-card px-3 py-2 shadow-sm transition-colors',
			!locked && 'hover:bg-muted',
			selected === slot.id && 'border-link bg-link/10 ring-2 ring-ring',
			dragId === slot.id && 'opacity-40',
			result &&
				(ok
					? 'border-success-border bg-success-muted pe-6'
					: 'border-destructive-border bg-destructive-muted pe-6')
		)}
		aria-label={`Karte ${slotLabel(slot.item, n)}${result ? (ok ? ', richtig' : ', falsch') : ''}`}
		aria-pressed={selected === slot.id}
		aria-disabled={locked}
		draggable={!locked}
		ondragstart={(e) => onDragStart(e, slot.id)}
		ondragend={() => ((dragId = null), (over = null))}
		onclick={() => !locked && (selected = selected === slot.id ? null : slot.id)}
	>
		<SlotItem {slot} {n} />
		{#if result && (inCat || !ok)}
			<span class="absolute top-1 right-1">
				{#if ok}<Check class="size-4 text-success" aria-hidden="true" />
				{:else}<X class="size-4 text-destructive" aria-hidden="true" />{/if}
			</span>
		{/if}
	</button>
{/snippet}

<p class="sr-only" aria-live="polite">{live}</p>
<p class="mb-3 text-sm text-muted-foreground">
	Ziehe die Karten in die passenden Kategorien – oder tippe erst eine Karte und dann eine Kategorie
	an.
</p>

<div
	role="group"
	aria-label="Karten"
	class={cn(
		'mb-4 flex min-h-20 flex-wrap content-start gap-2 rounded-md border border-dashed p-2',
		over === 'pool' && 'border-link bg-link/10'
	)}
	ondragover={(e) => onDragOver(e, 'pool')}
	ondragleave={() => over === 'pool' && (over = null)}
	ondrop={(e) => onDrop(e, null)}
>
	{#each pool as slot (slot.id)}
		{@render card(slot)}
	{:else}
		<p class="p-2 text-sm text-muted-foreground">Alle Karten liegen.</p>
	{/each}
	{#if selected && !locked && !pool.some((s) => s.id === selected)}
		<Button variant="outline" size="sm" onclick={() => (place(selected!, null), (selected = null))}>
			Karte zurücklegen
		</Button>
	{/if}
</div>

<div class="grid gap-3 sm:grid-cols-2">
	{#each content.categories as cat (cat.id)}
		{@const cards = content.items.filter((s) => value[s.id] === cat.id)}
		<!-- Tippen auf die freie Fläche der Box legt ab (Kinder treffen die Überschrift nicht immer); Tastatur: Überschrift-Knopf -->
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
		<div
			onclick={(e) => {
				if (selected && !(e.target as HTMLElement).closest('button')) tapCategory(cat.id);
			}}
			role="group"
			aria-label={`Kategorie ${cat.name}`}
			class={cn(
				'flex min-h-28 flex-col gap-2 rounded-md border-2 border-dashed p-2 transition-colors',
				over === cat.id && 'border-link bg-link/10',
				selected && !locked && 'border-link'
			)}
			ondragover={(e) => onDragOver(e, cat.id)}
			ondragleave={() => over === cat.id && (over = null)}
			ondrop={(e) => onDrop(e, cat.id)}
		>
			<button
				type="button"
				class={cn(
					'focus-ring min-h-11 rounded-md bg-muted px-3 py-2 text-start text-base font-medium',
					selected && !locked && 'bg-link/10'
				)}
				aria-label={selected && !locked ? `Hier ablegen: ${cat.name}` : cat.name}
				aria-disabled={locked || !selected}
				onclick={() => tapCategory(cat.id)}
			>
				{cat.name}
				<span class="text-sm font-normal text-muted-foreground tabular-nums">({cards.length})</span>
			</button>
			<div class="flex flex-wrap gap-2">
				{#each cards as slot (slot.id)}
					{@render card(slot)}
				{:else}
					<p class="p-1 text-sm text-muted-foreground">hier ablegen</p>
				{/each}
			</div>
		</div>
	{/each}
</div>

{#if !locked}
	<Button variant="outline" class="mt-3" onclick={reset} disabled={!Object.keys(value).length}>
		<RotateCcw /> Zurücksetzen
	</Button>
{/if}
