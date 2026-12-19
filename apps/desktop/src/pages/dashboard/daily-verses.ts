export type VerseLine = [text: string, source: string];

const presets: VerseLine[] = [
  ['行到水穷处，坐看云起时。', '王维'],
  ['今天留一点时间，做一件无用的小事。', '随想'],
  ['知之为知之，不知为不知，是知也。', '论语'],
  ['窗外的云，今天也没有固定的形状。', '日常'],
  ['明月松间照，清泉石上流。', '王维'],
  ['好问题比匆忙的答案更值得收藏。', '随想'],
  ['千里之行，始于足下。', '道德经'],
];
const cacheKey = 'islune.dashboard.verses.v2';
const endpoint = 'https://v1.hitokoto.cn/?min_length=6&max_length=20';

export function verseDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

export function localVerses(date: Date) {
  return [0, 1, 2].map((i) => presets[(date.getDay() + i) % presets.length]);
}

function validLine(item: unknown): item is VerseLine {
  return (
    Array.isArray(item) &&
    item.length === 2 &&
    item.every(
      (part) =>
        typeof part === 'string' &&
        part.trim().length > 0 &&
        part.length <= 20 &&
        !/[\r\n]/.test(part),
    )
  );
}

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// One shared query per local day. Neither the request nor the cache contains user records.
export async function dailyVerses(day: string): Promise<VerseLine[]> {
  try {
    const cache = JSON.parse(localStorage.getItem(cacheKey) ?? 'null');
    if (
      cache?.day === day &&
      Array.isArray(cache.lines) &&
      cache.lines.length === 3 &&
      cache.lines.every(validLine)
    )
      return cache.lines;
  } catch {
    /* A disabled or corrupt cache must not prevent a local fallback. */
  }
  const lines: VerseLine[] = [];
  const append = (line: unknown) => {
    if (validLine(line) && !lines.some(([text]) => text === line[0])) lines.push(line);
  };
  // Hitokoto v1 permits two requests per second. Space calls out even on fast networks.
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 1100));
    try {
      const response = await fetch(endpoint, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
      });
      if (!response.ok) break;
      const data = await response.json();
      append([data?.hitokoto, data?.from_who || data?.from]);
    } catch {
      break;
    }
  }
  for (const line of shuffle([...presets])) {
    if (lines.length === 3) break;
    append(line);
  }
  shuffle(lines);
  if (verseDay(new Date()) === day) {
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ day, lines }));
    } catch {
      /* React Query still retains today's set. */
    }
  }
  return lines;
}
