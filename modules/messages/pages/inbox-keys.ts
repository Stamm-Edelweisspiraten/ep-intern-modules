/**
 * Tastaturkürzel des Posteingangs (rein, getestet in `tests/unit/messages-inbox-keys.test.ts`).
 * Gelten nicht in Eingabefeldern/Editoren und nicht mit Strg/Cmd/Alt (Browser-Kürzel bleiben frei).
 */
export type InboxKeyAction =
	| 'next'
	| 'prev'
	| 'open'
	| 'reply'
	| 'reply-all'
	| 'forward'
	| 'compose'
	| 'toggle-read'
	| 'delete'
	| 'spam'
	| 'select'
	| 'search'
	| 'close'
	| 'help';

const KEYS: Record<string, InboxKeyAction> = {
	j: 'next',
	ArrowDown: 'next',
	k: 'prev',
	ArrowUp: 'prev',
	Enter: 'open',
	o: 'open',
	r: 'reply',
	a: 'reply-all',
	f: 'forward',
	c: 'compose',
	u: 'toggle-read',
	'#': 'delete',
	Delete: 'delete',
	'!': 'spam',
	x: 'select',
	'/': 'search',
	Escape: 'close',
	'?': 'help'
};

/** Kürzel-Übersicht für die Hilfe (Taste → Bedeutung) */
export const INBOX_KEY_HELP: [string, string][] = [
	['j / ↓', 'Nächste Nachricht'],
	['k / ↑', 'Vorherige Nachricht'],
	['Enter / o', 'Öffnen'],
	['r', 'Antworten'],
	['a', 'Allen antworten'],
	['f', 'Weiterleiten'],
	['c', 'Neue Nachricht'],
	['u', 'Gelesen / ungelesen'],
	['x', 'Auswählen'],
	['# / Entf', 'In den Papierkorb'],
	['!', 'Spam'],
	['/', 'Suchen'],
	['Esc', 'Schließen / Auswahl aufheben'],
	['?', 'Diese Übersicht']
];

export function inboxKeyAction(
	e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
	target: EventTarget | null
): InboxKeyAction | null {
	if (e.ctrlKey || e.metaKey || e.altKey) return null;
	const action = KEYS[e.key] ?? KEYS[e.key.toLowerCase()];
	if (!action) return null;
	if (isEditable(target)) return null;
	// Enter auf Knöpfen/Links und Pfeiltasten in Menüs/Listboxen gehören dem Element selbst
	if (isInteractive(target) && (action === 'open' || e.key.startsWith('Arrow'))) return null;
	return action;
}

function isEditable(t: EventTarget | null): boolean {
	const el = t as { tagName?: string; isContentEditable?: boolean } | null;
	if (!el?.tagName) return false;
	return (
		el.isContentEditable === true ||
		['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName.toUpperCase())
	);
}

function isInteractive(t: EventTarget | null): boolean {
	const el = t as { tagName?: string; getAttribute?: (n: string) => string | null } | null;
	if (!el?.tagName) return false;
	const role = el.getAttribute?.('role') ?? '';
	return (
		['BUTTON', 'A'].includes(el.tagName.toUpperCase()) ||
		['menuitem', 'option', 'tab', 'checkbox', 'combobox'].includes(role)
	);
}
