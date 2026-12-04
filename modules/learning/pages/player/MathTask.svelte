<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import type { AnswerResult, LearnerContent } from '../../schemas';

	let {
		content,
		value = $bindable(''),
		result
	}: {
		content: Extract<LearnerContent, { type: 'math' }>;
		value: string;
		result: AnswerResult | null;
	} = $props();
</script>

<div class="flex items-center gap-2">
	<Input
		bind:value
		inputmode="decimal"
		aria-label={content.unit ? `Ergebnis in ${content.unit}` : 'Ergebnis'}
		placeholder="Zahl"
		maxlength={50}
		autocomplete="off"
		readonly={!!result}
		aria-invalid={result ? !result.correct : undefined}
		class="h-11 max-w-48 text-base tabular-nums"
	/>
	{#if content.unit}<span class="text-base">{content.unit}</span>{/if}
</div>
