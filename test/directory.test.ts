import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, json, resetDatabase, seedBusiness, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetDatabase(t.ctx);
  await seedBusiness(t.ctx, {
    tenant: 'quinta-do-lago',
    name: 'Quinta do Lago',
    kind: 'weddings',
    description: 'A farm estate for weddings by the river.',
    city: 'Sintra',
    logoUrl: 'https://cdn.example/lago.png',
    primaryColor: '#2E7D32',
    crmBaseUrl: 'https://quinta-do-lago.crm.example',
  });
  await seedBusiness(t.ctx, { tenant: 'arena', name: 'Arena Norte', kind: 'concerts', city: 'Porto' });
  await seedBusiness(t.ctx, { tenant: 'casa-azul', name: 'Casa Azul', kind: 'weddings', city: 'Lisboa 100%' });
  await seedBusiness(t.ctx, { tenant: 'hidden', name: 'Hidden Venue', kind: 'weddings', listed: false });
});

type Page = { data: Array<Record<string, unknown>>; meta: { page: number; per_page: number; total: number } };
const list = async (query = '') => json<Page>(await t.app.inject({ method: 'GET', url: `/v1/directory${query}` }));

describe('GET /v1/directory', () => {
  it('lists only listed businesses, by name, with the public fields only', async () => {
    const page = await list();
    expect(page.meta).toEqual({ page: 1, per_page: 20, total: 3 });
    expect(page.data.map((b) => b.tenant)).toEqual(['arena', 'casa-azul', 'quinta-do-lago']);
    expect(page.data[2]).toEqual({
      tenant: 'quinta-do-lago',
      name: 'Quinta do Lago',
      kind: 'weddings',
      description: 'A farm estate for weddings by the river.',
      city: 'Sintra',
      logo_url: 'https://cdn.example/lago.png',
      primary_color: '#2E7D32',
    });
  });

  it('searches name, description and city, case-insensitively', async () => {
    expect((await list('?q=quinta')).data.map((b) => b.tenant)).toEqual(['quinta-do-lago']);
    expect((await list('?q=RIVER')).data.map((b) => b.tenant)).toEqual(['quinta-do-lago']);
    expect((await list('?q=porto')).data.map((b) => b.tenant)).toEqual(['arena']);
    expect((await list('?q=hidden')).data).toEqual([]);
    // LIKE wildcards are literal.
    expect((await list('?q=100%25')).data.map((b) => b.tenant)).toEqual(['casa-azul']);
    expect((await list('?q=_')).data).toEqual([]);
  });

  it('filters by kind', async () => {
    const page = await list('?kind=weddings');
    expect(page.data.map((b) => b.tenant)).toEqual(['casa-azul', 'quinta-do-lago']);
    expect(page.meta.total).toBe(2);
    expect((await list('?kind=weddings&q=sintra')).data.map((b) => b.tenant)).toEqual(['quinta-do-lago']);
  });

  it('pages by 20', async () => {
    for (let i = 0; i < 25; i += 1) {
      await seedBusiness(t.ctx, { tenant: `bulk-${String(i).padStart(2, '0')}`, name: `Bulk ${String(i).padStart(2, '0')}` });
    }
    const first = await list();
    const second = await list('?page=2');
    expect(first.data).toHaveLength(20);
    expect(second.data).toHaveLength(8);
    expect(second.meta).toEqual({ page: 2, per_page: 20, total: 28 });
    expect((await t.app.inject({ method: 'GET', url: '/v1/directory?page=0' })).statusCode).toBe(422);
  });
});

describe('GET /v1/directory/{tenant}', () => {
  it('shows one listed business', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/v1/directory/arena' });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toMatchObject({ tenant: 'arena', name: 'Arena Norte', kind: 'concerts' });
  });

  it('answers 404 for an unlisted, unknown or malformed tenant', async () => {
    for (const tenant of ['hidden', 'nobody', 'Bad%20Tenant']) {
      const response = await t.app.inject({ method: 'GET', url: `/v1/directory/${tenant}` });
      expect(response.statusCode).toBe(404);
      expect(json(response).code).toBe('business_not_found');
    }
  });
});
