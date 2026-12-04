import { expect, test, type Page } from '@playwright/test';

// Modul „Lernen“: Admin aktiviert das Modul, sieht die Lernübersicht und die Verwaltung.
// Lernen mit verknüpften Mitgliedern prüfen die Integrationstests (Aufbau im E2E zu aufwendig).

const ADMIN = { email: 'admin@example.test', password: 'e2e-admin-password-1' };
const ORIGIN = 'http://localhost:4173';

async function login(page: Page) {
	await page.goto('/login');
	await page.getByLabel('E-Mail').fill(ADMIN.email);
	await page.getByLabel('Passwort').fill(ADMIN.password);
	await page.getByRole('button', { name: 'Anmelden' }).click();
	await page.waitForURL(/\/dashboard/);
}

async function ensureLearningModule(page: Page) {
	const res = await page.request.get('/api/v1/modules', { headers: { origin: ORIGIN } });
	const list = ((await res.json()) as { data: { manifest: { id: string }; enabled: boolean }[] })
		.data;
	if (!list.find((m) => m.manifest.id === 'learning')?.enabled) {
		const r = await page.request.post('/api/v1/modules/learning/enable', {
			headers: { origin: ORIGIN }
		});
		expect(r.ok()).toBe(true);
		await page.reload();
	}
}

test('Lernübersicht und Verwaltung öffnen', async ({ page }) => {
	await login(page);
	await ensureLearningModule(page);
	await page.goto('/modules/learning');
	await expect(page.getByRole('heading', { name: 'Lernen', exact: true })).toBeVisible();

	await page.goto('/modules/learning/manage');
	await expect(page).toHaveURL(/\/modules\/learning\/manage/);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
