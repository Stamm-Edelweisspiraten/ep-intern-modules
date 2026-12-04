<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { MAX_ANSWER, MAX_STATEMENTS } from '../../schemas';

	let { statements = $bindable() }: { statements: { text: string; true: boolean }[] } = $props();
</script>

<fieldset class="space-y-3">
	<legend class="text-sm font-medium">Aussagen *</legend>
	<p class="text-xs text-muted-foreground">
		1 bis {MAX_STATEMENTS} Aussagen, jeweils wahr oder falsch.
	</p>
	<ol class="space-y-2">
		{#each statements as s, i (s)}
			<li class="flex flex-col gap-2 sm:flex-row sm:items-center">
				<Input bind:value={s.text} maxlength={MAX_ANSWER} aria-label={`Aussage ${i + 1}`} />
				<div class="flex shrink-0 gap-1">
					<div class="flex gap-1" role="group" aria-label={`Aussage ${i + 1}: Lösung`}>
						<Button
							type="button"
							size="sm"
							variant={s.true ? 'secondary' : 'ghost'}
							aria-pressed={s.true}
							onclick={() => (s.true = true)}>wahr</Button
						>
						<Button
							type="button"
							size="sm"
							variant={!s.true ? 'secondary' : 'ghost'}
							aria-pressed={!s.true}
							onclick={() => (s.true = false)}>falsch</Button
						>
					</div>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Aussage ${i + 1} entfernen`}
						disabled={statements.length <= 1}
						onclick={() => statements.splice(i, 1)}><Trash2 /></Button
					>
				</div>
			</li>
		{/each}
	</ol>
	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={statements.length >= MAX_STATEMENTS}
		onclick={() => statements.push({ text: '', true: true })}><Plus /> Aussage hinzufügen</Button
	>
</fieldset>
