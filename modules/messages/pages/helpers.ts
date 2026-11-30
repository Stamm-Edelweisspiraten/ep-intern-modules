import { ApiClientError } from '$lib/sdk/client';

export const BASE = '/modules/messages';

/** Aktionen auf Ordnern im Posteingang (Baum, Kopfzeile) */
export type FolderAction = 'create' | 'rename' | 'move' | 'delete' | 'details';

/** Schlüssel in `sessionStorage`, über den Mitglieder-/Gruppenliste die Auswahl an die Nachricht übergeben */
export const COMPOSE_KEY = 'messages:compose';

export interface ComposePreset {
	groupIds?: string[];
	members?: { id: string; name: string }[];
	/** Freie Adressen (z. B. Kontaktadressen von Teilnehmenden ohne Mitglied) */
	addresses?: string[];
	/** Aktion als Kontext für die Schreibhilfe (Info-Mail an Teilnehmende) */
	actionId?: string;
}

/**
 * Auswahl für „Neue Nachricht“ merken und die Seite öffnen. Wird auch von der Mitglieder- und
 * Gruppenliste benutzt (dort als `location.assign` auf den gleichen Pfad).
 */
export function composeUrl(): string {
	return `${BASE}/new`;
}

/** Verständlicher Fehlertext der API (Server-Meldungen sind deutsch und schon passend) */
export function errorText(e: unknown, fallback: string): string {
	if (e instanceof ApiClientError) return e.message || fallback;
	return fallback;
}

export function formatSize(bytes: number): string {
	if (bytes >= 1024 * 1024 * 1024)
		return `${(bytes / 1024 / 1024 / 1024).toFixed(1).replace('.', ',')} GB`;
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
	return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

export function formatDateTime(iso: string | null | undefined): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleString('de-DE', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
}

/** Formularwerte der Zugangsdaten eines Mailservers (`MailServerFields`) */
export interface ServerForm {
	enabled: boolean;
	host: string;
	port: string;
	secure: boolean;
	user: string;
	/** leer = gespeichertes Passwort behalten */
	password: string;
}

/** Kurzes Datum für die Mailliste: heute die Uhrzeit, dieses Jahr „12. Nov.“, sonst „12.11.24“ */
export function formatShortDate(iso: string, now = new Date()): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	if (d.toDateString() === now.toDateString()) {
		return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
	}
	if (d.getFullYear() === now.getFullYear()) {
		return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
	}
	return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** Initialen für den Avatar der Mailliste */
export function initialsOf(name: string): string {
	const parts = name
		.replace(/@.*$/, '')
		.split(/[\s._-]+/)
		.filter(Boolean);
	return (
		(parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')
	).toUpperCase();
}

/** Langes Datum im Kopf einer Mail: „Mo., 30. November 2026 um 15:16“ */
export function formatLongDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	const day = d.toLocaleDateString('de-DE', {
		weekday: 'short',
		day: 'numeric',
		month: 'long',
		year: 'numeric'
	});
	return `${day} um ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Zeitpunkte für die Wiedervorlage */
export function snoozeOptions(now = new Date()): { label: string; until: Date }[] {
	const at = (days: number, hour: number) => {
		const d = new Date(now);
		d.setDate(d.getDate() + days);
		d.setHours(hour, 0, 0, 0);
		return d;
	};
	const monday = (8 - now.getDay()) % 7 || 7;
	return [
		{ label: 'Später heute (in 3 Stunden)', until: new Date(now.getTime() + 3 * 3600_000) },
		{ label: 'Morgen früh (8 Uhr)', until: at(1, 8) },
		{ label: 'Nächste Woche (Montag, 8 Uhr)', until: at(monday, 8) }
	];
}
