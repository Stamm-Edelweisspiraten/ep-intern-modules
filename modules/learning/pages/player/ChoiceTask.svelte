<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { cn } from '$lib/utils';
	import type { AnswerResult, LearnerContent } from '../../schemas';
	import SlotItem, { slotLabel } from './SlotItem.svelte';

	let {
		content,
		value = $bindable([]),
		result
	}: {
		content: Extract<LearnerContent, { type: 'choice' }>;
		value: string[];
		result: AnswerResult | null;
	} = $props();

	function toggle(id: string) {
		if (result) return;
		if (!content.multiple) value = [id];
		else value = value.includes(id) ? value.filter((v) => v !== id) : [...value, id];
	}
</script>

<p class="mb-3 text-sm text-muted-foreground">
	{content.multiple ? 'Mehrere Antworten können richtig sein.' : 'Wähle eine Antwort.'}
</p>

<ul class="grid gap-2 sm:grid-cols-2" aria-label="Antworten">
	{#each content.options as option, i (option.id)}
		{@const on = value.includes(option.id)}
		{@const ok = result?.details[i]}
		<!-- Markierung nur bei gewählten oder falsch beurteilten Optionen (nicht gewählt + richtig = ruhig) -->
		{@const mark = result && (on || !ok)}
		<li>
			<button
				type="button"
				class={cn(
					'focus-ring flex min-h-14 w-full items-center gap-3 rounded-md border-2 bg-background p-3 text-start transition-colors',
					!result && 'hover:bg-muted',
					on && 'border-link bg-link/10',
					mark &&
						(ok
							? 'border-success-border bg-success-muted'
							: 'border-destructive-border bg-destructive-muted')
				)}
				aria-pressed={on}
				aria-disabled={!!result}
				aria-label={`${slotLabel(option.item, i)}${mark ? (ok ? ', richtig' : ', falsch') : ''}`}
				onclick={() => toggle(option.id)}
			>
				<span
					class={cn(
						'flex size-6 shrink-0 items-center justify-center border-2',
						content.multiple ? 'rounded' : 'rounded-full',
						on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50'
					)}
					aria-hidden="true"
				>
					{#if on}<Check class="size-4" />{/if}
				</span>
				<span class="min-w-0 flex-1"><SlotItem slot={option} n={i} /></span>
				{#if mark}
					{#if ok}<Check class="size-5 shrink-0 text-success" aria-hidden="true" />
					{:else}<X class="size-5 shrink-0 text-destructive" aria-hidden="true" />{/if}
				{/if}
			</button>
		</li>
	{/each}
</ul>
