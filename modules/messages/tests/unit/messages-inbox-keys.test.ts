/** Tastaturkürzel des Posteingangs und Kurzformate der Mailliste */
import { describe, expect, it } from 'bun:test';
import { formatShortDate, initialsOf } from '$modules/messages/pages/helpers';
import { inboxKeyAction } from '$modules/messages/pages/inbox-keys';

const key = (
	k: string,
	mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}
) => ({
	key: k,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	...mods
});
const el = (tagName: string, attrs: Record<string, string> = {}, editable = false) =>
	({
		tagName,
		isContentEditable: editable,
		getAttribute: (n: string) => attrs[n] ?? null
	}) as unknown as EventTarget;

describe('inboxKeyAction', () => {
	it('ordnet Tasten Aktionen zu (auch Großbuchstaben, Pfeile)', () => {
		expect(inboxKeyAction(key('j'), null)).toBe('next');
		expect(inboxKeyAction(key('ArrowUp'), el('DIV'))).toBe('prev');
		expect(inboxKeyAction(key('R'), null)).toBe('reply');
		expect(inboxKeyAction(key('#'), null)).toBe('delete');
		expect(inboxKeyAction(key('Delete'), null)).toBe('delete');
		expect(inboxKeyAction(key('?'), null)).toBe('help');
		expect(inboxKeyAction(key('q'), null)).toBeNull();
	});

	it('nie in Eingabefeldern, Editoren oder mit Strg/Cmd/Alt', () => {
		expect(inboxKeyAction(key('r'), el('INPUT'))).toBeNull();
		expect(inboxKeyAction(key('j'), el('TEXTAREA'))).toBeNull();
		expect(inboxKeyAction(key('Escape'), el('DIV', {}, true))).toBeNull();
		expect(inboxKeyAction(key('r', { ctrlKey: true }), null)).toBeNull();
		expect(inboxKeyAction(key('c', { metaKey: true }), null)).toBeNull();
	});

	it('Enter und Pfeile auf Knöpfen/Menüs bleiben beim Element, Buchstaben nicht', () => {
		expect(inboxKeyAction(key('Enter'), el('BUTTON'))).toBeNull();
		expect(inboxKeyAction(key('ArrowDown'), el('DIV', { role: 'menuitem' }))).toBeNull();
		expect(inboxKeyAction(key('j'), el('BUTTON'))).toBe('next');
	});
});

describe('Mailliste', () => {
	const now = new Date('2026-11-30T15:00:00');
	it('formatShortDate: heute Uhrzeit, dieses Jahr Tag + Monat, sonst mit Jahr', () => {
		expect(formatShortDate('2026-11-30T09:05:00', now)).toBe('09:05');
		expect(formatShortDate('2026-03-04T09:05:00', now)).toMatch(/^4\. März?\.?$/);
		expect(formatShortDate('2024-03-04T09:05:00', now)).toBe('04.03.24');
	});
	it('initialsOf: Name oder Adresse', () => {
		expect(initialsOf('Petra Maria Extern')).toBe('PE');
		expect(initialsOf('anna.lena@example.de')).toBe('AL');
		expect(initialsOf('')).toBe('?');
	});
});
