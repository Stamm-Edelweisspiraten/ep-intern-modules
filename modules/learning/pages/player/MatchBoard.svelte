<script lang="ts">
	// Zuordnen: links feste Felder, rechts ein Stapel Karten. Ziehen (HTML5 Drag & Drop) oder Tippen:
	// Karte antippen = auswählen, Feld antippen = ablegen. Jede Karte höchstens einmal.
	import Check from '@lucide/svelte/icons/check';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import X from '@lucide/svelte/icons/x';
	import { Button } from '$lib/components/ui/button';
	import { cn } from '$lib/utils';
	import {
		imageUrl,
		type AnswerResult,
		type LearnerContent,
		type MatchItem,
		type MatchSlot
	} from '../../schemas';

	let {
		content,
		value = $bindable({}),
		result
	}: {
		content: Extract<LearnerContent, { type: 'match' }>;
		value: Record<string, string>;
		result: AnswerResult | null;
	} = $props();

	let selected = $state<string | null>(null);
	let dragId = $state<string | null>(null);
	let over = $state<string | null>(null);
	let live = $state('');

	const locked = $derived(!!result);
	const used = $derived(new Set(Object.values(value)));
	const pool = $derived(content.right.filter((r) => !used.has(r.id)));
	const rightIndex = (id: string) => content.right.findIndex((r) => r.id === id);
	const rightById = (id: string | undefined) => content.right.find((r) => r.id === id);
	const label = (item: MatchItem, n: number) =>
		item.kind === 'text' ? item.text : `Bild ${n + 1}`;

	function place(rightId: string, leftId: string) {
		const next = Object.fromEntries(Object.entries(value).filter(([, r]) => r !== rightId));
		next[leftId] = rightId;
		value = next;
		const l = content.left.findIndex((s) => s.id === leftId);
		live = `${label(rightById(rightId)!.item, rightIndex(rightId))} zu ${label(content.left[l]!.item, l)} gelegt`;
	}

	function toPool(rightId: string) {
		value = Object.fromEntries(Object.entries(value).filter(([, r]) => r !== rightId));
		live = 'Karte zurückgelegt';
	}

	function tapZone(leftId: string) {
		if (locked) return;
		if (selected) {
			place(selected, leftId);
			selected = null;
		} else if (value[leftId]) selected = value[leftId];
	}

	function tapPool() {
		if (!locked && selected && used.has(selected)) toPool(selected);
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

	function onDrop(e: DragEvent, leftId: string | null) {
		e.preventDefault();
		const id = dragId ?? e.dataTransfer?.getData('text/plain');
		dragId = null;
		over = null;
		if (!id || !rightById(id)) return;
		if (leftId) place(id, leftId);
		else toPool(id);
	}

	function reset() {
		value = {};
		selected = null;
		live = 'Alle Karten zurückgelegt';
	}
</script>

{#snippet item(slot: MatchSlot, n: number)}
	{#if slot.item.kind === 'text'}
		<span class="text-base break-words">{slot.item.text}</span>
	{:else}
		<img
			src={imageUrl(slot.item.imageId, 'thumb')}
			alt={`Bild ${n + 1}`}
			loading="lazy"
			draggable="false"
			class="max-h-24 max-w-full rounded object-contain"
		/>
	{/if}
{/snippet}

<p class="sr-only" aria-live="polite">{live}</p>
<p class="mb-3 text-sm text-muted-foreground">
	Ziehe die Karten auf die passenden Felder – oder tippe erst eine Karte und dann ein Feld an.
</p>

<div class="grid gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
	<ul class="space-y-2" aria-label="Felder">
		{#each content.left as left, i (left.id)}
			{@const assigned = rightById(value[left.id])}
			{@const ok = result?.details[i]}
			<li class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-stretch gap-2">
				<div class="flex items-center justify-center rounded-md border bg-muted/40 p-2 text-center">
					{@render item(left, i)}
				</div>
				<button
					type="button"
					class={cn(
						'focus-ring relative flex min-h-14 items-center justify-center rounded-md border-2 border-dashed p-2 text-center transition-colors',
						assigned && 'border-solid bg-background',
						over === left.id && 'border-link bg-link/10',
						selected && !locked && 'border-link',
						result &&
							(ok
								? 'border-success-border bg-success-muted'
								: 'border-destructive-border bg-destructive-muted')
					)}
					aria-label={`Feld ${label(left.item, i)}: ${assigned ? label(assigned.item, rightIndex(assigned.id)) : 'leer'}${result ? (ok ? ', richtig' : ', falsch') : ''}`}
					aria-pressed={assigned && selected === assigned.id ? true : undefined}
					aria-disabled={locked}
					draggable={!!assigned && !locked}
					ondragstart={(e) => assigned && onDragStart(e, assigned.id)}
					ondragend={() => ((dragId = null), (over = null))}
					ondragover={(e) => onDragOver(e, left.id)}
					ondragleave={() => over === left.id && (over = null)}
					ondrop={(e) => onDrop(e, left.id)}
					onclick={() => tapZone(left.id)}
				>
					{#if assigned}
						<span class={cn(selected === assigned.id && 'opacity-50')}>
							{@render item(assigned, rightIndex(assigned.id))}
						</span>
					{:else}
						<span class="text-sm text-muted-foreground">hier ablegen</span>
					{/if}
					{#if result}
						<span class="absolute top-1 right-1">
							{#if ok}<Check class="size-4 text-success" aria-hidden="true" />
							{:else}<X class="size-4 text-destructive" aria-hidden="true" />{/if}
						</span>
					{/if}
				</button>
			</li>
		{/each}
	</ul>

	<div
		role="group"
		aria-label="Karten"
		class={cn(
			'flex min-h-20 flex-wrap content-start gap-2 rounded-md border border-dashed p-2',
			over === 'pool' && 'border-link bg-link/10'
		)}
		ondragover={(e) => onDragOver(e, 'pool')}
		ondragleave={() => over === 'pool' && (over = null)}
		ondrop={(e) => onDrop(e, null)}
	>
		{#each pool as slot (slot.id)}
			{@const n = rightIndex(slot.id)}
			<button
				type="button"
				class={cn(
					'focus-ring flex min-h-12 max-w-full items-center justify-center rounded-md border bg-card px-3 py-2 shadow-sm transition-colors hover:bg-muted',
					selected === slot.id && 'border-link bg-link/10 ring-2 ring-ring',
					dragId === slot.id && 'opacity-40'
				)}
				aria-label={`Karte ${label(slot.item, n)}`}
				aria-pressed={selected === slot.id}
				disabled={locked}
				draggable={!locked}
				ondragstart={(e) => onDragStart(e, slot.id)}
				ondragend={() => ((dragId = null), (over = null))}
				onclick={() => (selected = selected === slot.id ? null : slot.id)}
			>
				{@render item(slot, n)}
			</button>
		{:else}
			<p class="p-2 text-sm text-muted-foreground">Alle Karten liegen.</p>
		{/each}
		{#if selected && used.has(selected) && !locked}
			<Button variant="outline" size="sm" onclick={tapPool}>Karte zurücklegen</Button>
		{/if}
	</div>
</div>

{#if !locked}
	<Button variant="outline" class="mt-3" onclick={reset} disabled={!Object.keys(value).length}>
		<RotateCcw /> Zurücksetzen
	</Button>
{/if}
