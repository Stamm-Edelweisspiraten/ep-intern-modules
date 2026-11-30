/**
 * Nachrichten ohne das Modul „Mitglieder & Gruppen“ (optionale Abhängigkeit): Absender, Postfächer,
 * Senden an freie Adressen und Probestunden-Formular funktionieren; Mitglieder/Gruppen als Empfänger → 404 (Modul aus).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '$lib/sdk/types';
import messagesModule from '$modules/messages/module';
import type { MailboxesResponse, SendersResponse } from '$modules/messages/schemas';
import {
	bootstrapAdmin,
	contextForUser,
	createApiKey,
	enableModule,
	getDb,
	handleApiRequest,
	registerCoreApi,
	registerModule,
	schema,
	setMailTransportForTests,
	setSetting,
	syncModules,
	useTestDatabase
} from '$testing';

let close: () => Promise<void>;
let admin: RequestContext;
let key = '';

function M(path: string, json?: unknown) {
	const headers = new Headers({ authorization: `Bearer ${key}` });
	if (json !== undefined) headers.set('content-type', 'application/json');
	const url = new URL(`http://localhost:5173/api/v1/modules/messages${path}`);
	return handleApiRequest({
		request: new Request(url, {
			method: json === undefined ? 'GET' : 'POST',
			headers,
			body: json === undefined ? undefined : JSON.stringify(json)
		}),
		url,
		ip: '127.0.0.1'
	});
}
async function data<T>(res: Response, status = 200): Promise<T> {
	const body = await res.json();
	expect(res.status, JSON.stringify(body)).toBe(status);
	return body.data as T;
}

beforeAll(async () => {
	setMailTransportForTests({ sendMail: async () => undefined });
	({ close } = await useTestDatabase());
	registerCoreApi();
	// bewusst ohne membersModule
	registerModule(messagesModule);
	await syncModules();
	await bootstrapAdmin('admin@example.test', 'correct-horse-battery');
	const [u] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	await enableModule((await contextForUser(u!.id))!.ctx, 'messages');
	admin = (await contextForUser(u!.id))!.ctx;
	key = (await createApiKey(admin, { name: 'a', scopes: [...admin.permissions] })).key;
	await setSetting(admin, 'messages.domain', 'pfadfinder.test');
});
afterAll(async () => {
	await close();
});

describe('Nachrichten ohne Mitglieder & Gruppen', () => {
	it('liefert Absender und Postfächer (ohne Gruppen-Absender)', async () => {
		const s = await data<SendersResponse>(await M('/senders'));
		expect(s.membersEnabled).toBe(false);
		expect(s.senders.some((x) => x.kind === 'group')).toBe(false);
		const boxes = await data<MailboxesResponse>(await M('/mailboxes'));
		expect(boxes.mailboxes.some((b) => b.kind === 'group')).toBe(false);
	});

	it('löst freie Adressen auf, Mitglieder/Gruppen nicht', async () => {
		const empty = { memberIds: [], groupIds: [], excludeMemberIds: [] };
		const ok = await data<{ recipients: { address: string }[] }>(
			await M('/recipients/resolve', { ...empty, addresses: ['a@extern.example'] }),
			201
		);
		expect(ok.recipients.map((r) => r.address)).toEqual(['a@extern.example']);
		const res = await M('/recipients/resolve', {
			...empty,
			memberIds: ['00000000-0000-0000-0000-000000000000'],
			addresses: []
		});
		expect(res.status).toBe(404);
	});
});
