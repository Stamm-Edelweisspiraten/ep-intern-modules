<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { cn } from '$lib/utils';
	import type { AnswerResult, LearnerContent } from '../../schemas';

	let {
		content,
		value = $bindable({}),
		result
	}: {
		content: Extract<LearnerContent, { type: 'truefalse' }>;
		value: Record<string, boolean>;
		result: AnswerResult | null;
	} = $props();

	const choices = [
		{ v: true, label: 'wahr' },
		{ v: false, label: 'falsch' }
	];
</script>

<ul class="space-y-3" aria-label="Aussagen">
	{#each content.statements as s, i (s.id)}
		{@const ok = result?.details[i]}
		<li
			class={cn(
				'flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center',
				result &&
					(ok
						? 'border-success-border bg-success-muted'
						: 'border-destructive-border bg-destructive-muted')
			)}
		>
			<p class="flex-1 text-base break-words">
				{s.text}
				{#if result}
					<span class="sr-only">{ok ? '(richtig)' : '(falsch beantwortet)'}</span>
				{/if}
			</p>
			<div class="flex items-center gap-2" role="group" aria-label={`Aussage ${i + 1}`}>
				{#each choices as c (c.label)}
					{@const on = value[s.id] === c.v}
					<button
						type="button"
						class={cn(
							'focus-ring min-h-11 min-w-20 rounded-md border-2 bg-background px-3 text-base font-medium transition-colors',
							!result && 'hover:bg-muted',
							on && 'border-link bg-link/10'
						)}
						aria-pressed={on}
						aria-disabled={!!result}
						onclick={() => !result && (value = { ...value, [s.id]: c.v })}
					>
						{c.label}
					</button>
				{/each}
				{#if result}
					{#if ok}<Check class="size-5 text-success" aria-hidden="true" />
					{:else}<X class="size-5 text-destructive" aria-hidden="true" />{/if}
				{/if}
			</div>
		</li>
	{/each}
</ul>
