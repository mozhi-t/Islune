export interface Service {
  id: string;
  price_minor: number;
  currency: string;
  billing_cycle: string;
  billing_interval?: number;
  start_date: string;
  next_billing_date: string;
  status?: string;
  auto_renew?: number;
  trial_end_date?: string;
}
export interface Payment {
  amount_minor: number;
  currency: string;
  paid_at: string;
}
export function currencyDigits(currency: string) {
  return (
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}
export function parseMinor(value: string, currency: string): number {
  const digits = currencyDigits(currency);
  const clean = value.trim();
  if (!new RegExp(`^\\d+(?:\\.\\d{0,${digits}})?$`).test(clean))
    throw new Error(`请输入非负金额，${currency} 最多支持 ${digits} 位小数`);
  const [integer, fraction = ''] = clean.split('.');
  const result =
    BigInt(integer) * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, '0') || '0');
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('金额超出安全范围');
  return Number(result);
}
export function formatMinor(minor: number, currency: string) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(
    minor / 10 ** currencyDigits(currency),
  );
}
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
export function monthlyCost(services: Service[]): Record<string, number> {
  const groups: Record<string, [bigint, bigint]> = {};
  for (const s of services.filter((s) => !s.status || s.status === 'active')) {
    if (!Number.isSafeInteger(s.price_minor) || s.price_minor < 0)
      throw new Error('订阅金额不是安全整数');
    let numerator = BigInt(s.price_minor);
    let denominator = BigInt(Math.max(1, s.billing_interval || 1));
    if (s.billing_cycle === 'year') denominator *= 12n;
    if (s.billing_cycle === 'week') {
      numerator *= 3652425n;
      denominator *= 840000n;
    }
    if (s.billing_cycle === 'day') {
      numerator *= 3652425n;
      denominator *= 120000n;
    }
    const [n, d] = groups[s.currency] || [0n, 1n];
    const nextN = n * denominator + numerator * d;
    const nextD = d * denominator;
    const common = gcd(nextN, nextD);
    groups[s.currency] = [nextN / common, nextD / common];
  }
  return Object.fromEntries(
    Object.entries(groups).map(([currency, [n, d]]) => {
      const minor = Number((n * 2n + d) / (d * 2n));
      if (!Number.isSafeInteger(minor)) throw new Error('累计金额超出安全范围');
      return [currency, minor];
    }),
  );
}
export function actualSpend(payments: Payment[], month: string): Record<string, number> {
  const groups: Record<string, number> = {};
  for (const p of payments.filter((p) => p.paid_at.slice(0, 7) === month)) {
    if (!Number.isSafeInteger(p.amount_minor)) throw new Error('付款金额不是安全整数');
    groups[p.currency] = (groups[p.currency] || 0) + p.amount_minor;
    if (!Number.isSafeInteger(groups[p.currency])) throw new Error('累计金额超出安全范围');
  }
  return groups;
}
export function billingDates(service: Service, from: string, until: string): string[] {
  if (service.status && service.status !== 'active') return [];
  if (service.auto_renew === 0)
    return service.next_billing_date >= from &&
      service.next_billing_date <= until &&
      (!service.trial_end_date || service.next_billing_date >= service.trial_end_date)
      ? [service.next_billing_date]
      : [];
  const anchor = new Date(`${service.start_date || service.next_billing_date}T12:00:00Z`);
  if (!Number.isFinite(anchor.getTime())) return [];
  const dates: string[] = [];
  const interval = Math.max(1, service.billing_interval || 1);
  for (let index = 0; index < 50000; index++) {
    const next = new Date(anchor);
    const offset = index * interval;
    if (service.billing_cycle === 'day' || service.billing_cycle === 'week')
      next.setUTCDate(anchor.getUTCDate() + offset * (service.billing_cycle === 'week' ? 7 : 1));
    else {
      const month = anchor.getUTCMonth() + offset * (service.billing_cycle === 'year' ? 12 : 1);
      next.setUTCDate(1);
      next.setUTCMonth(month);
      next.setUTCDate(
        Math.min(
          anchor.getUTCDate(),
          new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate(),
        ),
      );
    }
    const date = next.toISOString().slice(0, 10);
    if (date > until) break;
    if (date >= from && (!service.trial_end_date || date >= service.trial_end_date))
      dates.push(date);
  }
  return dates;
}
export function expectedSpend(services: Service[], month: string): Record<string, number> {
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
  const groups: Record<string, number> = {};
  for (const s of services) {
    const count = billingDates(s, `${month}-01`, end).length;
    groups[s.currency] = (groups[s.currency] || 0) + s.price_minor * count;
    if (!Number.isSafeInteger(groups[s.currency])) throw new Error('累计金额超出安全范围');
  }
  return groups;
}
/** Upcoming twelve calendar months; never multiply an already rounded monthly average. */
export function annualForecast(services: Service[], startMonth: string): Record<string, number> {
  const groups: Record<string, number> = {};
  for (let i = 0; i < 12; i++) {
    const month = new Date(
      Date.UTC(Number(startMonth.slice(0, 4)), Number(startMonth.slice(5, 7)) - 1 + i, 1),
    )
      .toISOString()
      .slice(0, 7);
    for (const [currency, amount] of Object.entries(expectedSpend(services, month))) {
      groups[currency] = (groups[currency] || 0) + amount;
      if (!Number.isSafeInteger(groups[currency])) throw new Error('累计金额超出安全范围');
    }
  }
  return groups;
}
