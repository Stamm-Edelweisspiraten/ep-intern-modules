<script lang="ts">
	import { onMount } from 'svelte';
	import { apiFetch, ApiClientError } from '$lib/sdk/client';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import {
		ChoiceChips,
		EmptyState,
		ErrorState,
		LoadingState,
		PageHeader
	} from '$lib/components/layout';
	import { BASE, type LearnOverview } from '../schemas';
	import LearningTabs from './LearningTabs.svelte';

	const MEMBER_KEY = 'learning.member';

	let overview = $state<LearnOverview | null>(null);
	let loading = $state(true);
	let loadError = $state('');
	let memberId = $state('');

	async function load() {
		try {
			overview = await apiFetch<LearnOverview>(`${BASE}/learn`);
			let stored = '';
			try {
				stored = localStorage.getItem(MEMBER_KEY) ?? '';
			} catch {
				/* privater Modus o. Ä. */
			}
			const ids = overview.members.map((m) => m.id);
			memberId = ids.includes(memberId) ? memberId : ids.includes(stored) ? stored : (ids[0] ?? '');
			loadError = '';
		} catch (e) {
			loadError =
				e instanceof ApiClientError ? e.message || 'Laden fehlgeschlagen' : 'Laden fehlgeschlagen';
		} finally {
			loading = false;
		}
	}

	onMount(() => void load());

	function choose(id: string) {
		memberId = id;
		try {
			localStorage.setItem(MEMBER_KEY, id);
		} catch {
			/* egal */
		}
	}

	const member = $derived(overview?.members.find((m) => m.id === memberId));
	const hasPaths = $derived(!!member?.groups.some((g) => g.units.some((u) => u.paths.length > 0)));
	const action = (done: number, count: number) =>
		done === 0 ? 'Starten' : done < count ? 'Weiter' : 'Wiederholen';
</script>

<div class="space-y-6">
	<PageHeader title="Lernen" description="Lernpfade deiner Gruppen – Aufgabe für Aufgabe." />
	<LearningTabs active="learn" />

	{#if loading}
		<LoadingState label="Lernpfade werden geladen" rows={4} />
	{:else if loadError || !overview}
		<ErrorState message={loadError} onretry={load} />
	{:else if overview.members.length === 0}
		<EmptyState
			title="Kein Mitglied verknüpft"
			description="Dein Konto ist noch mit keinem Mitglied verbunden. Frag deine Gruppenleitung, dann kannst du hier loslegen."
		/>
	{:else}
		{#if overview.members.length > 1}
			<ChoiceChips
				legend="Wer lernt?"
				class="px-0"
				options={overview.members.map((m) => ({ value: m.id, label: m.name }))}
				value={memberId}
				onchange={choose}
			/>
		{/if}

		{#if !member || !hasPaths}
			<EmptyState
				title="Noch keine Lernpfade"
				description="Sobald deine Gruppenleitung einen Lernpfad veröffentlicht, findest du ihn hier."
			/>
		{:else}
			{#each member.groups.filter((g) => g.units.some((u) => u.paths.length)) as group (group.id)}
				<section class="space-y-4" aria-labelledby={`group-${group.id}`}>
					<h2 id={`group-${group.id}`} class="text-section">{group.name}</h2>
					{#each group.units.filter((u) => u.paths.length) as unit (unit.id)}
						<div class="space-y-3">
							<div>
								<h3 class="font-medium">{unit.title}</h3>
								{#if unit.description}
									<p class="text-sm text-muted-foreground">{unit.description}</p>
								{/if}
							</div>
							<ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
								{#each unit.paths as p (p.id)}
									{@const pct = p.taskCount ? Math.round((p.doneCount / p.taskCount) * 100) : 0}
									<li>
										<Card.Root class="h-full">
											<Card.Content class="flex h-full flex-col gap-3">
												<div class="flex-1 space-y-1">
													<Card.Title level={4}>{p.title}</Card.Title>
													{#if p.description}
														<p class="text-sm text-muted-foreground">{p.description}</p>
													{/if}
												</div>
												<div class="space-y-1">
													<div
														class="h-2 overflow-hidden rounded-full bg-muted"
														role="progressbar"
														aria-label={`Fortschritt ${p.title}`}
														aria-valuemin={0}
														aria-valuemax={p.taskCount}
														aria-valuenow={p.doneCount}
													>
														<div
															class="h-full rounded-full bg-success"
															style:width={`${pct}%`}
														></div>
													</div>
													<p class="text-xs text-muted-foreground tabular-nums">
														{p.doneCount} von {p.taskCount} erledigt
													</p>
												</div>
												<Button
													href={`/modules/learning/paths/${p.id}?member=${encodeURIComponent(member.id)}`}
													size="lg"
													variant={p.doneCount >= p.taskCount && p.taskCount
														? 'outline'
														: 'default'}
												>
													{action(p.doneCount, p.taskCount)}
												</Button>
											</Card.Content>
										</Card.Root>
									</li>
								{/each}
							</ul>
						</div>
					{/each}
				</section>
			{/each}
		{/if}
	{/if}
</div>
