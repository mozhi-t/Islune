import type { ExchangeRateTable } from '@islune/plugin-protocol';

// Every caller reads the same public feed. No plugin input goes to the provider.
const quotes = ['CNY', 'EUR', 'GBP', 'HKD', 'JPY', 'KWD'];
const endpoint = 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=' + quotes.join(',');
const lifetime = 6 * 60 * 60 * 1000;

export function isExchangeRateRequest(command: string, args: Record<string, unknown>) {
  return command === 'service_request' && args.operation === 'exchangeRates.latest';
}

async function requestRates() {
  const response = await fetch(endpoint, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('暂时无法获取参考汇率');
  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length > quotes.length) throw new Error('汇率表无效');
  const rates: ExchangeRateTable = {};
  for (const row of rows) {
    if (row?.base !== 'USD' || !quotes.includes(row.quote) || rates[row.quote])
      throw new Error('汇率表无效');
    const { rate, date } = row;
    const time = Date.parse(date);
    if (
      !Number.isFinite(rate) ||
      rate <= 0 ||
      typeof date !== 'string' ||
      !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== date ||
      time > Date.now() + 86_400_000 ||
      time < Date.now() - 7 * 86_400_000
    )
      continue;
    rates[row.quote] = { date, rate };
  }
  if (!Object.keys(rates).length) throw new Error('没有有效的参考汇率');
  return rates;
}

// Pages and dashboard widgets run in separate frames. Share their in-flight read
// and cache only complete responses so a missing quote can be retried at once.
let cached: { fetched: number; rates: ExchangeRateTable } | undefined;
let pending: Promise<ExchangeRateTable> | undefined;
export function latestExchangeRates() {
  const now = Date.now();
  if (cached && now >= cached.fetched && now - cached.fetched < lifetime)
    return Promise.resolve(cached.rates);
  pending ??= requestRates()
    .then((rates) => {
      if (Object.keys(rates).length === quotes.length) cached = { fetched: Date.now(), rates };
      return rates;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
