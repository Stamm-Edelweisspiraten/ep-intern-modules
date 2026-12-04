<script lang="ts">
	// Reihenfolge: senkrechte Liste. Ziehen (HTML5 Drag & Drop) auf eine andere Position oder ↑/↓ (Tippen, Tastatur).
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Check from '@lucide/svelte/icons/check';
	import GripVertical from '@lucide/svelte/icons/grip-vertical';
	import X from '@lucide/svelte/icons/x';
	import { Button } from '$lib/components/ui/button';
	import { cn } from '$lib/utils';
	import type { AnswerResult, LearnerContent } from '../../schemas';
	import SlotItem, { slotLabel } from './SlotItem.svelte';

	let {
		content,
		value = $bindable([]),
		result
	}: {
		content: Extract<LearnerContent, { type: 'order' }>;
		value: string[];
		result: AnswerResult | null;
	} = $props();

	let dragId = $state<string | null>(null);
	let over = $state<number | null>(null);
	let live = $state('');

	const locked = $derived(!!result);
	const index = (id: string) => content.items.findIndex((s) => s.id === id);
	const valid = $derived(
		value.length === content.items.length && value.every((id) => index(id) >= 0)
	);
	const list = $derived(valid ? value.map((id) => content.items[index(id)]!) : content.items);

	function move(id: string, to: number) {
		const ids = list.map((s) => s.id);
		const from = ids.indexOf(id);
		if (from < 0 || to < 0 || to >= ids.length || from === to) return;
		ids.splice(from, 1);
		ids.splice(to, 0, id);
		value = ids;
		const n = index(id);
		live = `${slotLabel(content.items[n]!.item, n)} jetzt an Position ${to + 1} von ${ids.length}`;
	}

	function onDragStart(e: DragEvent, id: string) {
		if (locked) return e.preventDefault();
		dragId = id;
		e.dataTransfer?.setData('text/plain', id);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}

	function onDragOver(e: DragEvent, i: number) {
		if (!dragId) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		over = i;
	}

	function onDrop(e: DragEvent, i: number) {
		e.preventDefault();
		const id = dragId ?? e.dataTransfer?.getData('text/plain');
		dragId = null;
		over = null;
		if (id) move(id, i);
	}
</script>

<p class="sr-only" aria-live="polite">{live}</p>
<p class="mb-3 text-sm text-muted-foreground">
	Bring die Karten in die richtige Reihenfolge – ziehen oder mit den Pfeilen verschieben.
</p>

<ol class="space-y-2" aria-label="Reihenfolge">
	{#each list as slot, i (slot.id)}
		{@const n = index(slot.id)}
		{@const ok = result?.details[i]}
		<li
			class={cn(
				'flex items-center gap-2 rounded-md border-2 bg-card p-2 shadow-sm transition-colors',
				!locked && 'cursor-grab',
				over === i && dragId !== slot.id && 'border-link bg-link/10',
				dragId === slot.id && 'opacity-40',
				result &&
					(ok
						? 'border-success-border bg-success-muted'
						: 'border-destructive-border bg-destructive-muted')
			)}
			draggable={!locked}
			ondragstart={(e) => onDragStart(e, slot.id)}
			ondragend={() => ((dragId = null), (over = null))}
			ondragover={(e) => onDragOver(e, i)}
			ondragleave={() => over === i && (over = null)}
			ondrop={(e) => onDrop(e, i)}
		>
			<span class="w-6 shrink-0 text-center text-sm font-medium text-muted-foreground tabular-nums">
				{i + 1}.
			</span>
			{#if !locked}<GripVertical
					class="size-4 shrink-0 text-muted-foreground"
					aria-hidden="true"
				/>{/if}
			<span class="min-w-0 flex-1">
				<SlotItem {slot} {n} />
				{#if result}<span class="sr-only">{ok ? ', richtig' : ', falsch'}</span>{/if}
			</span>
			{#if result}
				{#if ok}<Check class="size-5 shrink-0 text-success" aria-hidden="true" />
				{:else}<X class="size-5 shrink-0 text-destructive" aria-hidden="true" />{/if}
			{:else}
				<Button
					variant="outline"
					size="icon"
					class="size-11 shrink-0"
					aria-label={`${slotLabel(slot.item, n)} nach oben`}
					disabled={i === 0}
					onclick={() => move(slot.id, i - 1)}
				>
					<ArrowUp />
				</Button>
				<Button
					variant="outline"
					size="icon"
					class="size-11 shrink-0"
					aria-label={`${slotLabel(slot.item, n)} nach unten`}
					disabled={i === list.length - 1}
					onclick={() => move(slot.id, i + 1)}
				>
					<ArrowDown />
				</Button>
			{/if}
		</li>
	{/each}
</ol>
