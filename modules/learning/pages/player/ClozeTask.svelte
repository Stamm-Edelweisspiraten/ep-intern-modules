<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { cn } from '$lib/utils';
	import { MAX_ANSWER, type AnswerResult, type LearnerContent } from '../../schemas';

	let {
		content,
		value = $bindable([]),
		result
	}: {
		content: Extract<LearnerContent, { type: 'cloze' }>;
		value: string[];
		result: AnswerResult | null;
	} = $props();

	/** Breite wächst mit der Eingabe (mind. 5, höchstens 20 Zeichen) */
	const width = (s: string | undefined) => `${Math.min(20, Math.max(5, (s ?? '').length + 2))}ch`;
</script>

<p class="text-base leading-[2.6]">
	{#each content.parts as part, i (i)}<span class="whitespace-pre-wrap">{part}</span
		>{#if i < content.parts.length - 1}
			{@const ok = result?.details[i]}
			<span class="inline-flex items-center gap-0.5 align-baseline">
				<input
					bind:value={value[i]}
					aria-label={`Lücke ${i + 1}${result ? (ok ? ', richtig' : ', falsch') : ''}`}
					maxlength={MAX_ANSWER}
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					readonly={!!result}
					aria-invalid={result ? !ok : undefined}
					style:width={width(value[i])}
					class={cn(
						'focus-ring h-9 rounded-md border bg-background px-2 text-base',
						result &&
							(ok
								? 'border-success-border bg-success-muted'
								: 'border-destructive-border bg-destructive-muted')
					)}
				/>
				{#if result}
					{#if ok}<Check class="size-4 text-success" aria-hidden="true" />
					{:else}<X class="size-4 text-destructive" aria-hidden="true" />{/if}
				{/if}
			</span>
		{/if}{/each}
</p>
