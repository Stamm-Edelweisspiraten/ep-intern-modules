import { ApiClientError } from '$lib/sdk/client';

/** Fehlermeldung aus `ApiClientError` (Server-Text), sonst Ersatztext */
export function errorText(e: unknown, fallback: string): string {
	return e instanceof ApiClientError ? e.message || fallback : fallback;
}

/** Liste mit Element `from` an Position `to` (für ↑/↓-Sortieren) */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
	const next = [...list];
	const [item] = next.splice(from, 1);
	next.splice(to, 0, item as T);
	return next;
}

/** HTML → kurzer Klartext für Vorschauen */
export function plainText(html: string, max = 160): string {
	const text = (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return text.length > max ? `${text.slice(0, max)} …` : text;
}
