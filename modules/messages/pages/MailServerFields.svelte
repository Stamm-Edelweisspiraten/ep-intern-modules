<script lang="ts">
	import { FormField } from '$lib/components/layout';
	import { Input } from '$lib/components/ui/input';
	import { Switch } from '$lib/components/ui/switch';
	import type { ServerForm } from './helpers';

	/** Zugangsdaten eines Mailservers (IMAP oder SMTP) im Postfach-Dialog */

	let {
		kind,
		value = $bindable(),
		hasPassword = false,
		error = null
	}: {
		kind: 'imap' | 'smtp';
		value: ServerForm;
		/** Passwort ist gespeichert (wird nie angezeigt) */
		hasPassword?: boolean;
		error?: string | null;
	} = $props();

	const id = (f: string) => `extra-mailbox-${kind}-${f}`;
	const title = $derived(
		kind === 'imap' ? 'Empfang über eigenen IMAP-Server' : 'Versand über eigenen SMTP-Server'
	);
	const hint = $derived(
		kind === 'imap'
			? 'Ruft neue Mails jede Minute direkt in dieses Postfach ab. Die Mails bleiben auf dem Server. Aus = Mails kommen über das Catch-all-Postfach.'
			: 'Sendet Mails mit dieser Absenderadresse über den eigenen Server. Aus = Mailserver des Stamms.'
	);

	function toggleSecure(on: boolean) {
		value.secure = on;
		// gängige Ports mitziehen, solange der Port noch dem anderen Standard entspricht
		const swap: Record<string, string> =
			kind === 'imap' ? { '993': '143', '143': '993' } : { '465': '587', '587': '465' };
		if (swap[value.port]) value.port = swap[value.port]!;
	}
</script>

<section class="space-y-3 rounded-lg border p-3" aria-labelledby={id('heading')}>
	<div class="flex items-start justify-between gap-3">
		<div class="space-y-0.5">
			<h3 id={id('heading')} class="text-sm font-semibold">{title}</h3>
			<p class="text-xs text-muted-foreground">{hint}</p>
		</div>
		<Switch id={id('enabled')} bind:checked={value.enabled} aria-labelledby={id('heading')} />
	</div>
	{#if value.enabled}
		<div class="grid gap-3 sm:grid-cols-[1fr_7rem]">
			<FormField label="Server" id={id('server')} required>
				<Input
					id={id('server')}
					bind:value={value.host}
					autocomplete="off"
					placeholder={kind === 'imap' ? 'imap.beispiel.de' : 'smtp.beispiel.de'}
				/>
			</FormField>
			<FormField label="Port" id={id('port')} required>
				<Input id={id('port')} bind:value={value.port} inputmode="numeric" autocomplete="off" />
			</FormField>
		</div>
		<div class="flex items-center gap-2">
			<Switch
				id={id('secure')}
				checked={value.secure}
				onCheckedChange={(on: boolean) => toggleSecure(on)}
			/>
			<label for={id('secure')} class="text-sm">
				TLS direkt ({kind === 'imap' ? '993' : '465'}); aus = STARTTLS ({kind === 'imap'
					? '143'
					: '587'})
			</label>
		</div>
		<div class="grid gap-3 sm:grid-cols-2">
			<FormField label="Benutzer" id={id('user')} required={kind === 'imap'}>
				<Input id={id('user')} bind:value={value.user} autocomplete="off" />
			</FormField>
			<FormField
				label="Passwort"
				id={id('password')}
				hint={hasPassword ? 'Gespeichert – leer lassen, um es zu behalten' : undefined}
			>
				<Input
					id={id('password')}
					type="password"
					bind:value={value.password}
					autocomplete="new-password"
					placeholder={hasPassword ? '••••••••' : ''}
				/>
			</FormField>
		</div>
		{#if kind === 'imap'}
			<FormField label="Ordner" id={id('folder')} hint="Standard: INBOX">
				<Input id={id('folder')} bind:value={value.folder} autocomplete="off" placeholder="INBOX" />
			</FormField>
		{/if}
		{#if error}
			<p role="alert" class="text-xs text-destructive">{error}</p>
		{/if}
	{/if}
</section>
