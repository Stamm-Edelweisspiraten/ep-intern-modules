<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import { MAX_ANSWER, type AnswerResult, type LearnerContent } from '../../schemas';

	let {
		value = $bindable(''),
		result
	}: {
		content: Extract<LearnerContent, { type: 'text' }>;
		value: string;
		result: AnswerResult | null;
	} = $props();
</script>

<Input
	bind:value
	aria-label="Deine Antwort"
	placeholder="Deine Antwort"
	maxlength={MAX_ANSWER}
	autocomplete="off"
	readonly={!!result}
	aria-invalid={result ? !result.correct : undefined}
	class="h-11 text-base"
/>
