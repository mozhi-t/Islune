import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const rows = ['CNY', 'EUR', 'GBP', 'HKD', 'JPY', 'KWD'].map((quote, index) => ({
  base: 'USD',
  quote,
  rate: index + 0.5,
  date: '2026-09-02',
}));
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-03T08:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shares one fixed anonymous GET across frames and refreshes after six hours', async () => {
  const { latestExchangeRates } = await import('./exchange-rates');
  const request = vi.fn(async () => Response.json(rows));
  vi.stubGlobal('fetch', request);
  const [page, widget] = await Promise.all([latestExchangeRates(), latestExchangeRates()]);
  expect(widget).toEqual(page);
  expect(page.JPY).toEqual({ rate: 4.5, date: '2026-09-02' });
  expect(await latestExchangeRates()).toEqual(page);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    'https://api.frankfurter.dev/v2/rates?base=USD&quotes=CNY,EUR,GBP,HKD,JPY,KWD',
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    }),
  );
  vi.advanceTimersByTime(6 * 60 * 60 * 1000);
  await latestExchangeRates();
  expect(request).toHaveBeenCalledTimes(2);
});

it('discards failed, malformed, stale and incomplete responses instead of caching them', async () => {
  const { latestExchangeRates } = await import('./exchange-rates');
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json([{ ...rows[0], base: 'EUR' }]))
    .mockResolvedValueOnce(Response.json([rows[0], rows[0]]))
    .mockResolvedValueOnce(
      Response.json([
        { ...rows[0], rate: 0 },
        { ...rows[1], date: '2026-08-03' },
        { ...rows[2], date: 'invalid' },
        { ...rows[3], rate: '7.5' },
        { ...rows[4], date: '2027-01-01' },
      ]),
    )
    .mockResolvedValueOnce(Response.json(rows.slice(1)))
    .mockResolvedValueOnce(Response.json(rows));
  vi.stubGlobal('fetch', request);
  for (let i = 0; i < 4; i++) await expect(latestExchangeRates()).rejects.toThrow();
  expect((await latestExchangeRates()).CNY).toBeUndefined();
  expect((await latestExchangeRates()).CNY?.rate).toBe(0.5);
});
