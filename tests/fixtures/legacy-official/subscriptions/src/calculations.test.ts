import { describe, expect, it } from 'vitest';
import {
  actualSpend,
  annualForecast,
  billingDates,
  expectedSpend,
  monthlyCost,
  parseMinor,
  type Service,
} from './calculations';
const service: Service = {
  id: 'a',
  price_minor: 12000,
  currency: 'CNY',
  billing_cycle: 'year',
  start_date: '2026-01-31',
  next_billing_date: '2027-01-31',
  status: 'active',
};
describe('subscription accounting', () => {
  it('separates actual payments, forecasts and monthly equivalent cost', () => {
    expect(monthlyCost([service])).toEqual({ CNY: 1000 });
    expect(expectedSpend([service], '2026-02')).toEqual({ CNY: 0 });
    expect(
      actualSpend([{ amount_minor: 12000, currency: 'CNY', paid_at: '2026-01-31' }], '2026-02'),
    ).toEqual({});
  });
  it('preserves currency precision without floating point accumulation', () => {
    expect(parseMinor('0.29', 'CNY')).toBe(29);
    expect(parseMinor('150', 'JPY')).toBe(150);
    expect(parseMinor('1.123', 'KWD')).toBe(1123);
    expect(() => parseMinor('1.001', 'CNY')).toThrow();
    expect(() => parseMinor('-1', 'CNY')).toThrow();
  });
  it('clamps short months then returns to the original billing day', () => {
    expect(
      billingDates({ ...service, billing_cycle: 'month' }, '2026-01-01', '2026-03-31'),
    ).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  });
  it('keeps currencies separate and ignores inactive subscriptions', () => {
    expect(
      monthlyCost([
        service,
        { ...service, id: 'b', currency: 'USD' },
        { ...service, status: 'cancelled' },
      ]),
    ).toEqual({ CNY: 1000, USD: 1000 });
  });
  it('handles leap days and interval billing', () => {
    expect(
      billingDates({ ...service, start_date: '2024-02-29' }, '2025-01-01', '2025-12-31'),
    ).toEqual(['2025-02-28']);
    expect(
      billingDates(
        { ...service, billing_cycle: 'month', billing_interval: 3 },
        '2026-01-01',
        '2026-06-30',
      ),
    ).toEqual(['2026-01-31', '2026-04-30']);
  });
  it('forecasts actual billing dates without monthly rounding loss', () => {
    const small = { ...service, price_minor: 101 };
    expect(monthlyCost([small])).toEqual({ CNY: 8 });
    expect(annualForecast([small], '2026-01')).toEqual({ CNY: 101 });
    expect(
      annualForecast(
        [{ ...service, billing_cycle: 'month', auto_renew: 0, next_billing_date: '2026-02-01' }],
        '2026-01',
      ),
    ).toEqual({ CNY: 12000 });
  });
  it('does not predict charges during a free trial', () => {
    expect(
      billingDates(
        { ...service, billing_cycle: 'month', trial_end_date: '2026-03-01' },
        '2026-01-01',
        '2026-03-31',
      ),
    ).toEqual(['2026-03-31']);
  });
});
