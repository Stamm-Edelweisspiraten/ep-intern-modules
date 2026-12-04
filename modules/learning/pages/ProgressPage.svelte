<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { ApiClientError, apiFetch } from '$lib/sdk/client';
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
	import * as Card from '$lib/components/ui/card';
	import * as Table from '$lib/components/ui/table';
	import {
		EmptyState,
		ErrorState,
		LoadingState,
		PageHeader,
		PageTitle
	} from '$lib/components/layout';
	import { BASE, TASK_TYPE_LABELS, type PathProgress } from '../schemas';
	import { errorText } from './manage';

	let { params }: ModulePageProps = $props();
	const id = $derived(params.id ?? '');

	let data = $state<PathProgress | null>(null);
	let loading = $state(true);
	let notFound = $state(false);
	let loadError = $state('');

	async function load() {
		try {
			data = await apiFetch<PathProgress>(`${BASE}/paths/${id}/progress`);
			notFound = false;
			loadError = '';
		} catch (e) {
			if (e instanceof ApiClientError && e.status === 404) notFound = true;
			else loadError = errorText(e, 'Laden fehlgeschlagen');
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		void id;
		loading = true;
		void load();
	});

	const correctCount = (m: PathProgress['members'][number]) =>
		Object.values(m.results).filter((r) => r.correct).length;
	const tries = (n: number) => (n === 1 ? '1 Versuch' : `${n} Versuche`);
</script>

<PageTitle title={data ? `Fortschritt: ${data.path.title}` : 'Fortschritt'} />

<div class="space-y-6">
	<div>
		<nav aria-label="Navigation" class="mb-2">
			<a
				href={`${BASE}/manage/paths/${id}`}
				class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
			>
				<ArrowLeft class="size-4" aria-hidden="true" /> Zum Lernpfad
			</a>
		</nav>
		<PageHeader
			title={data ? `Fortschritt: ${data.path.title}` : 'Fortschritt'}
			description={data ? `${data.path.groupName} · ${data.path.unitTitle}` : undefined}
		/>
	</div>

	{#if loading}
		<LoadingState label="Fortschritt wird geladen" rows={5} />
	{:else if notFound}
		<EmptyState
			title="Lernpfad nicht gefunden"
			description="Der Lernpfad existiert nicht oder du hast keinen Zugriff darauf."
		/>
	{:else if loadError || !data}
		<ErrorState message={loadError || 'Laden fehlgeschlagen'} onretry={load} />
	{:else if data.tasks.length === 0}
		<EmptyState title="Noch keine Aufgaben" description="Der Lernpfad hat noch keine Aufgaben." />
	{:else if data.members.length === 0}
		<EmptyState title="Keine Mitglieder" description="Die Gruppe hat noch keine Mitglieder." />
	{:else}
		<Card.Root>
			<Card.Content class="overflow-x-auto">
				<Table.Root>
					<Table.Caption class="text-left">
						✓ richtig · ✗ falsch (mit Anzahl Versuche) · – offen
					</Table.Caption>
					<Table.Header>
						<Table.Row>
							<Table.Head scope="col">Mitglied</Table.Head>
							{#each data.tasks as t, i (t.id)}
								<Table.Head scope="col" class="text-center" title={TASK_TYPE_LABELS[t.type]}>
									<span aria-hidden="true">{i + 1}</span>
									<span class="sr-only">Aufgabe {i + 1} ({TASK_TYPE_LABELS[t.type]})</span>
								</Table.Head>
							{/each}
							<Table.Head scope="col" class="text-right">Richtig</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.members as m (m.id)}
							<Table.Row>
								<Table.Head scope="row" class="font-medium">{m.name}</Table.Head>
								{#each data.tasks as t (t.id)}
									{@const r = m.results[t.id]}
									<Table.Cell class="text-center">
										{#if !r}
											<span class="text-muted-foreground" aria-hidden="true">–</span>
											<span class="sr-only">offen</span>
										{:else if r.correct}
											<span class="inline-flex items-center text-success" title={tries(r.tries)}>
												<Check class="size-4" aria-hidden="true" />
												<span class="sr-only">richtig, {tries(r.tries)}</span>
											</span>
										{:else}
											<span
												class="inline-flex items-center gap-0.5 text-destructive tabular-nums"
												title={tries(r.tries)}
											>
												<X class="size-4" aria-hidden="true" />
												<span aria-hidden="true">{r.tries}</span>
												<span class="sr-only">falsch, {tries(r.tries)}</span>
											</span>
										{/if}
									</Table.Cell>
								{/each}
								<Table.Cell class="text-right tabular-nums">
									{correctCount(m)} / {data.tasks.length}
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</Card.Content>
		</Card.Root>
	{/if}
</div>
