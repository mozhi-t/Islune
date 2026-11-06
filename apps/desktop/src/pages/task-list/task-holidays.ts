import { queryOptions, useQueries } from '@tanstack/react-query';
import { z } from 'zod';

const source = 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master';
const maxTimer = 2_147_483_647;
const retryInterval = 60 * 60 * 1000;
const schedule = z.object({
  year: z.number().int(),
  days: z
    .array(
      z.object({
        date: z.iso.date(),
        name: z.string().trim().min(1).max(80),
        isOffDay: z.boolean(),
      }),
    )
    .min(1)
    .max(366),
});
const cacheRecord = schedule.extend({ fetchedAt: z.number().int().nonnegative() });
type HolidaySchedule = z.infer<typeof cacheRecord>;

function key(year: number) {
  return `task-list.holiday-cn.v1.${year}`;
}

function read(year: number) {
  try {
    const parsed = cacheRecord.safeParse(JSON.parse(localStorage.getItem(key(year)) ?? 'null'));
    return parsed.success && parsed.data.year === year ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function expiresAt(fetchedAt: number) {
  const date = new Date(fetchedAt);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 3);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return +date;
}

async function load(year: number, memory?: HolidaySchedule): Promise<HolidaySchedule> {
  const stored = read(year);
  const cached = memory && (!stored || memory.fetchedAt > stored.fetchedAt) ? memory : stored;
  const now = Date.now();
  if (cached && cached.fetchedAt <= now && now < expiresAt(cached.fetchedAt)) return cached;

  const response = await fetch(`${source}/${year}.json`, {
    signal: AbortSignal.timeout(8000),
    cache: 'no-cache',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error(`Holiday schedule request failed (${response.status})`);
  const data = schedule.parse(await response.json());
  if (data.year !== year || !data.days.some((day) => day.date.startsWith(`${year}-`))) {
    throw new Error('Holiday schedule does not match the requested year');
  }
  const updated = { ...data, fetchedAt: Date.now() };
  try {
    localStorage.setItem(key(year), JSON.stringify(updated));
  } catch {
    // The fetched schedule remains available for this session if storage is unavailable.
  }
  return updated;
}

export function useTaskHolidays(dates: string[]) {
  const years = new Set<number>();
  for (const date of dates) {
    const year = Number(date.slice(0, 4));
    years.add(year);
    // The next year's notice can include a New Year break starting in December.
    if (date.slice(5, 7) === '12') years.add(year + 1);
  }
  const results = useQueries({
    queries: [...years]
      .sort((a, b) => a - b)
      .map((year) =>
        queryOptions({
          queryKey: ['task-holidays', year],
          queryFn: ({ client, queryKey }) =>
            load(year, client.getQueryData<HolidaySchedule>(queryKey)),
          initialData: () => read(year),
          retry: false,
          refetchInterval: (query) => {
            const cached = query.state.data;
            if (!cached || query.state.status === 'error') return retryInterval;
            return Math.min(maxTimer, Math.max(1000, expiresAt(cached.fetchedAt) - Date.now()));
          },
        }),
      ),
  });
  return new Map(
    results.flatMap(({ data }) => data?.days.map((day) => [day.date, day] as const) ?? []),
  );
}
