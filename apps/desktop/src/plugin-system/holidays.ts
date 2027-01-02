// The embedded Android WebView has no network access. It may request a
// public calendar by year, but cannot supply a URL, query, credentials or headers.
export async function holidayCalendar(payload: unknown) {
  const year =
    payload && typeof payload === 'object' && 'year' in payload ? payload.year : undefined;
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 1900 || year > 2199)
    throw new Error('节假日年份无效');
  const response = await fetch(
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + year + '.json',
    {
      signal: AbortSignal.timeout(8000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-cache',
    },
  );
  if (!response.ok) throw new Error('暂时无法获取节假日安排');
  const text = await response.text();
  if (text.length > 128 * 1024) throw new Error('节假日数据过大');
  const data = JSON.parse(text);
  if (data?.year !== year || !Array.isArray(data.days) || data.days.length > 366)
    throw new Error('节假日数据无效');
  return { year, days: data.days };
}
