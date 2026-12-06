import { usePluginOptions } from '../plugins/plugin-management';
import { Select } from '@islune/ui';
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CreditCard, History, Pause, Pencil, Plus, Trash2, Wallet } from 'lucide-react';
import {
  Badge,
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  Empty,
  Field,
  Switch,
  Input,
} from '@islune/ui';
import { NumberStepper } from '../../components/NumberStepper';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { number, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import {
  actualSpend,
  annualForecast,
  billingDates,
  currencyDigits,
  expectedSpend,
  formatMinor,
  monthlyCost,
  parseMinor,
  type Payment,
  type Service,
} from '../../../../../tests/fixtures/legacy-official/subscriptions/src/calculations';

const cycleLabels: Record<string, string> = { month: '月', year: '年', week: '周', day: '天' };
const today = () => new Date().toLocaleDateString('en-CA');
function asService(r: Row): Service {
  return {
    id: r.id,
    price_minor: number(r, 'price_minor'),
    currency: text(r, 'currency', 'CNY'),
    billing_cycle: text(r, 'billing_cycle', 'month'),
    billing_interval: number(r, 'billing_interval', 1),
    start_date: text(r, 'start_date', today()),
    next_billing_date: text(r, 'next_billing_date', today()),
    status: text(r, 'status', 'active'),
    auto_renew: number(r, 'auto_renew', 1),
    trial_end_date: text(r, 'trial_end_date'),
  };
}

const majorAmount = (minor: number, currency: string) => minor / 10 ** currencyDigits(currency);

function AmountField({
  label,
  currency,
  value,
  onChange,
  isDisabled,
}: {
  label: string;
  currency: string;
  value: number;
  onChange: (value: number) => void;
  isDisabled: boolean;
}) {
  const digits = currencyDigits(currency);
  const step = 10 ** -digits;
  return (
    <NumberStepper
      label={label}
      minValue={0}
      maxValue={majorAmount(Number.MAX_SAFE_INTEGER, currency)}
      step={step}
      formatOptions={{ minimumFractionDigits: digits, maximumFractionDigits: digits }}
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      isRequired
      commitBehavior="validate"
      validationBehavior="native"
    />
  );
}

function amountInMinorUnits(
  amount: number,
  currency: string,
  originalMinor: number,
  originalCurrency: string,
) {
  if (currency === originalCurrency && amount === majorAmount(originalMinor, currency)) {
    return originalMinor;
  }
  return parseMinor(amount.toFixed(currencyDigits(currency)), currency);
}

export default function Subscriptions() {
  const options = usePluginOptions('official.subscriptions');
  const records = useRecords('official.subscriptions', 'services', {
    orderBy: 'next_billing_date',
  });
  const payments = useRecords('official.subscriptions', 'payments', {
    orderBy: 'paid_at',
    descending: true,
  });
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [paying, setPaying] = useState<Row | null>(null);
  const [history, setHistory] = useState<Row | null>(null);
  const [month, setMonth] = useState(today().slice(0, 7));
  const [chosenCurrency, setCurrency] = useState<string>();
  const [chosenFilter, setFilter] = useState<string>();
  const [chosenView, setView] = useState<string>();
  const currency = chosenCurrency ?? String(options.statsCurrency ?? 'CNY');
  const filter = chosenFilter ?? String(options.defaultFilter ?? 'active');
  const view = chosenView ?? String(options.defaultView ?? 'list');
  const notify = useAppStore((s) => s.notify);
  const services = records.rows.map(asService);
  const paymentValues: Payment[] = payments.rows.map((r) => ({
    amount_minor: number(r, 'amount_minor'),
    currency: text(r, 'currency', 'CNY'),
    paid_at: text(r, 'paid_at'),
  }));
  const currencies = [
    ...new Set([
      'CNY',
      currency,
      ...services.map((s) => s.currency),
      ...paymentValues.map((p) => p.currency),
    ]),
  ];
  const cost = monthlyCost(services);
  const yearly = annualForecast(services, month);
  const actual = actualSpend(paymentValues, month);
  const expected = expectedSpend(services, month);
  const active = records.rows.filter(
    (r) => filter === 'all' || text(r, 'status', 'active') === filter,
  );
  const trend = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const date = new Date(`${month}-01T12:00:00`);
        date.setMonth(date.getMonth() - 11 + i);
        const m = date.toLocaleDateString('en-CA').slice(0, 7);
        return {
          month: m.slice(5),
          actual: (actualSpend(paymentValues, m)[currency] || 0) / 10 ** currencyDigits(currency),
          expected: (expectedSpend(services, m)[currency] || 0) / 10 ** currencyDigits(currency),
        };
      }),
    [records.data, payments.data, month, currency],
  );
  const categoryServices = records.rows
    .filter(
      (r) => text(r, 'status', 'active') === 'active' && text(r, 'currency', 'CNY') === currency,
    )
    .reduce<Record<string, Service[]>>((groups, row) => {
      const category = text(row, 'category', '未分类');
      (groups[category] ||= []).push(asService(row));
      return groups;
    }, {});
  const categories = Object.fromEntries(
    Object.entries(categoryServices).map(([name, services]) => [
      name,
      monthlyCost(services)[currency] || 0,
    ]),
  );
  return (
    <>
      <PageHeader
        title="订阅与开销"
        meta={
          <label className="page-header-meta-label">
            <span>统计币种</span>
            <Select
              aria-label="统计币种"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </label>
        }
        actions={
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus size={15} />
            添加订阅
          </Button>
        }
      />
      <QueryError
        error={records.error || payments.error}
        retry={() => {
          void records.refetch();
          void payments.refetch();
        }}
      />
      <div className="stats-grid">
        {[
          ['本月实际支出', actual[currency] || 0, '仅统计已确认付款'],
          ['本月预计扣费', expected[currency] || 0, '根据订阅周期计算'],
          ['等效月均成本', cost[currency] || 0, '按有效订阅摊销'],
          ['年度费用预测', yearly[currency] || 0, '从所选月起未来十二个月'],
        ].map(([title, amount, hint]) => (
          <div className="stat-card surface" key={String(title)}>
            <span className="label">{title}</span>
            <div className="metric">{formatMinor(Number(amount), currency)}</div>
            <small>{hint}</small>
          </div>
        ))}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,2fr) minmax(200px,1fr)',
          gap: 16,
          marginBottom: 24,
        }}
      >
        <section className="surface" style={{ padding: 22 }}>
          <div className="section-title" style={{ marginTop: 0 }}>
            <h2>支出趋势</h2>
            <Input
              type="month"
              aria-label="统计月份"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              style={{
                width: 150,
                flexShrink: 0,
                border: 0,
                background: 'transparent',
                color: 'var(--muted)',
                fontSize: 11,
              }}
            />
          </div>
          <div style={{ width: '100%', height: 170 }}>
            <ResponsiveContainer>
              <BarChart data={trend} barGap={3}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="month"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 9, fill: 'var(--muted)' }}
                />
                <YAxis hide />
                <Tooltip
                  contentStyle={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius)',
                    fontSize: 11,
                  }}
                />
                <Bar name="实际支出" dataKey="actual" fill="#7e9fcc" radius={[3, 3, 0, 0]} />
                <Bar name="预计扣费" dataKey="expected" fill="#dce5f3" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
        <section className="surface" style={{ padding: 22 }}>
          <h3>分类月均成本</h3>
          {Object.entries(categories).length ? (
            Object.entries(categories).map(([name, amount]) => (
              <div className="widget-list-row" key={name}>
                <span>{name}</span>
                <span className="money" style={{ marginLeft: 'auto' }}>
                  {formatMinor(amount, currency)}
                </span>
              </div>
            ))
          ) : (
            <p className="muted" style={{ marginTop: 20, fontSize: 11 }}>
              添加订阅后查看分类分布。
            </p>
          )}
        </section>
      </div>
      <div className="filter-tabs">
        {[
          ['active', '有效订阅'],
          ['paused', '已暂停'],
          ['cancelled', '已取消'],
          ['all', '全部'],
        ].map(([id, title]) => (
          <Button
            variant="ghost"
            className={filter === id ? 'active' : ''}
            key={id}
            onClick={() => setFilter(id)}
          >
            {title}
          </Button>
        ))}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <Button variant="ghost" onClick={() => setView(view === 'list' ? 'cards' : 'list')}>
            {view === 'list' ? '卡片视图' : '列表视图'}
          </Button>
          <span className="muted" style={{ alignSelf: 'center', fontSize: 10 }}>
            {active.length} 项订阅
          </span>
        </div>
      </div>
      {view === 'list' ? (
        <div className="surface" style={{ overflowX: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>服务</th>
                <th>订阅费用</th>
                <th>下次扣费</th>
                <th>分类 / 状态</th>
                <th>管理</th>
              </tr>
            </thead>
            <tbody>
              {active.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div style={{ display: 'flex', gap: 11, alignItems: 'center' }}>
                      <div className="plugin-icon" style={{ width: 33, height: 33, fontSize: 13 }}>
                        {text(row, 'name').slice(0, 1).toUpperCase()}
                      </div>
                      <strong style={{ fontSize: 12, fontWeight: 550 }}>{text(row, 'name')}</strong>
                    </div>
                  </td>
                  <td className="money">
                    {formatMinor(number(row, 'price_minor'), text(row, 'currency', 'CNY'))}
                    <small className="muted">
                      {' '}
                      /{' '}
                      {number(row, 'billing_interval', 1) > 1
                        ? number(row, 'billing_interval')
                        : ''}
                      {cycleLabels[text(row, 'billing_cycle', 'month')]}
                    </small>
                  </td>
                  <td>{text(row, 'next_billing_date')}</td>
                  <td>
                    <Badge color="gray">{text(row, 'category', '未分类')}</Badge>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <Button
                        variant="ghost"
                        onClick={() => setPaying(row)}
                        aria-label={`记录${text(row, 'name')}付款`}
                      >
                        <CreditCard size={14} />
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => setEditing(row)}
                        aria-label={`编辑${text(row, 'name')}`}
                      >
                        <Pencil size={13} />
                      </Button>
                      <Button variant="ghost" onClick={() => setHistory(row)} aria-label="付款历史">
                        <History size={13} />
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          records.update.mutate({
                            id: row.id,
                            values: {
                              status: text(row, 'status') === 'paused' ? 'active' : 'paused',
                            },
                          })
                        }
                        aria-label="暂停或恢复订阅"
                      >
                        <Pause size={13} />
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label="删除订阅"
                        onClick={async () => {
                          const id = row.id;
                          if (
                            await confirmDialog({
                              title: '删除订阅？',
                              description: '将此订阅移入回收站，付款记录会保留。',
                              confirmLabel: '移入回收站',
                              variant: 'danger',
                            })
                          )
                            records.remove.mutate(id);
                        }}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!active.length && (
            <Empty
              title="给持续投入一个清晰的记录"
              description="添加第一个订阅，开始了解每月开销。"
              action={<Button onClick={() => setEditing('new')}>添加订阅</Button>}
            />
          )}
        </div>
      ) : (
        <div className="cards-grid">
          {active.map((row) => (
            <article className="plugin-card surface" key={row.id}>
              <div className="plugin-top">
                <div className="plugin-icon">
                  <Wallet size={20} />
                </div>
                <div>
                  <h3>{text(row, 'name')}</h3>
                  <small>{text(row, 'category', '未分类')}</small>
                </div>
              </div>
              <div className="metric" style={{ margin: '20px 0' }}>
                {formatMinor(number(row, 'price_minor'), text(row, 'currency', 'CNY'))}
                <small> / {cycleLabels[text(row, 'billing_cycle', 'month')]}</small>
              </div>
              <footer>
                <span className="muted" style={{ fontSize: 10 }}>
                  {text(row, 'next_billing_date')}
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <Button onClick={() => setEditing(row)}>编辑</Button>
                  <Button onClick={() => setPaying(row)}>记录付款</Button>
                </div>
              </footer>
            </article>
          ))}
        </div>
      )}
      {editing && (
        <ServiceForm
          record={editing}
          defaults={options}
          onClose={() => setEditing(null)}
          onSave={async (values) => {
            try {
              if (editing === 'new') await records.insert.mutateAsync(values);
              else await records.update.mutateAsync({ id: editing.id, values });
              setEditing(null);
              notify('订阅已保存');
            } catch (e) {
              notify((e as Error).message, 'error');
            }
          }}
        />
      )}{' '}
      {paying && (
        <PaymentForm
          record={paying}
          onClose={() => setPaying(null)}
          onSave={async (values) => {
            await payments.insert.mutateAsync(values);
            const upcoming = billingDates(
              asService(paying),
              new Date(Date.now() + 86400000).toLocaleDateString('en-CA'),
              `${new Date().getFullYear() + 10}-12-31`,
            )[0];
            if (upcoming)
              await records.update.mutateAsync({
                id: paying.id,
                values: { next_billing_date: upcoming },
              });
            setPaying(null);
            notify('付款已记录，实际支出已更新');
          }}
        />
      )}
      <Dialog
        open={!!history}
        onOpenChange={(v) => {
          if (!v) setHistory(null);
        }}
        title={`${history ? text(history, 'name') : ''} · 付款历史`}
      >
        {payments.rows
          .filter((p) => text(p, 'service_id') === history?.id)
          .map((p) => (
            <div className="widget-list-row" key={p.id}>
              <span>{text(p, 'paid_at').slice(0, 10)}</span>
              <strong style={{ marginLeft: 'auto' }}>
                {formatMinor(number(p, 'amount_minor'), text(p, 'currency', 'CNY'))}
              </strong>
            </div>
          ))}
        {!payments.rows.some((p) => text(p, 'service_id') === history?.id) && (
          <Empty title="还没有付款记录" description="预计扣费不会自动计入实际支出。" />
        )}
        <DialogFooter>
          <Button variant="primary" onClick={() => setHistory(null)}>
            关闭
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
function ServiceForm({
  record,
  defaults,
  onClose,
  onSave,
}: {
  record: Row | 'new';
  defaults: Record<string, string | number | boolean>;
  onClose: () => void;
  onSave: (values: Record<string, unknown>) => Promise<void>;
}) {
  const row =
    record === 'new'
      ? {
          id: '',
          currency: defaults.defaultCurrency,
          billing_cycle: defaults.defaultCycle,
          billing_interval: defaults.defaultInterval,
          auto_renew: defaults.defaultAutoRenew === false ? 0 : 1,
          reminder_days: defaults.defaultReminderDays,
        }
      : record;
  const [name, setName] = useState(text(row, 'name'));
  const originalCurrency = text(row, 'currency', 'CNY');
  const originalMinor = number(row, 'price_minor');
  const [currency, setCurrency] = useState(originalCurrency);
  const [amount, setAmount] = useState(majorAmount(originalMinor, originalCurrency));
  const [cycle, setCycle] = useState(text(row, 'billing_cycle', 'month'));
  const [interval, setInterval] = useState(number(row, 'billing_interval', 1));
  const [start, setStart] = useState(text(row, 'start_date', today()));
  const [next, setNext] = useState(text(row, 'next_billing_date', today()));
  const [category, setCategory] = useState(text(row, 'category'));
  const [status, setStatus] = useState(text(row, 'status', 'active'));
  const [renew, setRenew] = useState(!!number(row, 'auto_renew'));
  const [trial, setTrial] = useState(text(row, 'trial_end_date'));
  const [cancel, setCancel] = useState(text(row, 'cancel_before_date'));
  const [method, setMethod] = useState(text(row, 'payment_method'));
  const [reminder, setReminder] = useState(number(row, 'reminder_days', 3));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={onClose} title={record === 'new' ? '添加订阅' : '编辑订阅'}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            if (!Number.isInteger(interval) || interval < 1 || interval > 120)
              throw new Error('计费间隔须为 1 到 120 之间的整数。');
            if (!Number.isInteger(reminder) || reminder < 0 || reminder > 365)
              throw new Error('提前提醒天数须为 0 到 365 之间的整数。');
            await onSave({
              name: name.trim(),
              currency,
              price_minor: amountInMinorUnits(amount, currency, originalMinor, originalCurrency),
              billing_cycle: cycle,
              billing_interval: interval,
              start_date: start,
              next_billing_date: next,
              category,
              status,
              auto_renew: renew ? 1 : 0,
              trial_end_date: trial || null,
              cancel_before_date: cancel || null,
              payment_method: method,
              reminder_days: reminder,
              reminder_policy: { days: reminder },
            });
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-grid">
          <Field label="服务名称">
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="分类">
            <Input
              value={category}
              placeholder="软件工具、影音、云服务…"
              onChange={(e) => setCategory(e.target.value)}
            />
          </Field>
          <AmountField
            label="费用"
            currency={currency}
            value={amount}
            onChange={setAmount}
            isDisabled={busy}
          />
          <Field label="币种">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'KWD'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <Field label="计费周期">
            <Select value={cycle} onChange={(e) => setCycle(e.target.value)}>
              {Object.entries(cycleLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <NumberStepper
            label="每隔几个周期"
            minValue={1}
            maxValue={120}
            value={interval}
            onChange={setInterval}
            isDisabled={busy}
            isRequired
            commitBehavior="validate"
            validationBehavior="native"
          />
          <Field label="开始日期">
            <Input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="下次扣费日期">
            <Input type="date" required value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label="试用结束">
            <Input type="date" value={trial} onChange={(e) => setTrial(e.target.value)} />
          </Field>
          <Field label="最晚取消日期">
            <Input type="date" value={cancel} onChange={(e) => setCancel(e.target.value)} />
          </Field>
          <Field label="付款方式">
            <Input value={method} onChange={(e) => setMethod(e.target.value)} />
          </Field>
          <NumberStepper
            label="提前提醒（天）"
            minValue={0}
            maxValue={365}
            value={reminder}
            onChange={setReminder}
            isDisabled={busy}
            isRequired
            commitBehavior="validate"
            validationBehavior="native"
          />
          <Field label="状态">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">有效</option>
              <option value="paused">暂停</option>
              <option value="cancelled">取消</option>
            </Select>
          </Field>
          <Field label="自动续费">
            <Switch checked={renew} onChange={(e) => setRenew(e.target.checked)} />
          </Field>
        </div>
        {error && <p style={{ color: '#d54d54', marginTop: 15 }}>{error}</p>}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            保存订阅
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
function PaymentForm({
  record,
  onClose,
  onSave,
}: {
  record: Row;
  onClose: () => void;
  onSave: (values: Record<string, unknown>) => Promise<void>;
}) {
  const currency = text(record, 'currency', 'CNY');
  const originalMinor = number(record, 'price_minor');
  const [amount, setAmount] = useState(majorAmount(originalMinor, currency));
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={`记录付款 · ${text(record, 'name')}`}
      description="只记录已经发生的付款，不会将预计扣费自动记为支出。"
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSave({
              service_id: record.id,
              currency,
              amount_minor: amountInMinorUnits(amount, currency, originalMinor, currency),
              paid_at: date,
            });
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-grid">
          <AmountField
            label={`金额（${currency}）`}
            currency={currency}
            value={amount}
            onChange={setAmount}
            isDisabled={busy}
          />
          <Field label="付款日期">
            <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        {error && <p style={{ color: '#d54d54' }}>{error}</p>}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            确认付款
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
