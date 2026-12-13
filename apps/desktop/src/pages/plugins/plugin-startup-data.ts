const maximumPageBytes = 256 * 1024;
const retentionTime = 120_000;

function boundedJson(value: unknown, limit: number) {
  let remaining = limit;
  try {
    const json = JSON.stringify(value, (key, item: unknown) => {
      remaining -= key.length + (typeof item === 'string' ? item.length : 1);
      if (remaining < 0) throw new RangeError('Plugin startup data is too large');
      return item;
    });
    return json !== undefined && json.length <= limit ? json : undefined;
  } catch {
    return undefined;
  }
}

export function createPluginStartupData() {
  const pages = new Map<string, { responses: Map<string, string>; bytes: number; timer: number }>();
  let revision = 0;

  function discard(key: string) {
    const page = pages.get(key);
    if (page) window.clearTimeout(page.timer);
    pages.delete(key);
  }

  return {
    revision: () => revision,
    clear() {
      revision += 1;
      for (const key of pages.keys()) discard(key);
    },
    discard,
    store(
      key: string,
      command: string,
      args: Record<string, unknown>,
      value: unknown,
      startedAt: number,
    ) {
      if (startedAt !== revision) return;
      const request = boundedJson([command, args], 4096);
      if (!request) return;
      const page = pages.get(key);
      if (page?.responses.has(request)) return;
      const room = (maximumPageBytes - (page?.bytes ?? 0)) / 2 - request.length;
      if (room <= 0) return;
      const response = boundedJson(value, room);
      if (response === undefined) return;
      const entry = page ?? {
        responses: new Map<string, string>(),
        bytes: 0,
        timer: window.setTimeout(() => discard(key), retentionTime),
      };
      entry.responses.set(request, response);
      entry.bytes += (request.length + response.length) * 2;
      pages.set(key, entry);
    },
    read(key: string, command: string, args: Record<string, unknown>, consume: boolean): unknown {
      const request = boundedJson([command, args], 4096);
      const page = pages.get(key);
      if (!request || !page) return undefined;
      const response = page.responses.get(request);
      if (response === undefined) return undefined;
      if (consume) {
        page.responses.delete(request);
        page.bytes -= (request.length + response.length) * 2;
        if (!page.responses.size) discard(key);
      }
      return JSON.parse(response);
    },
  };
}

export type PluginStartupData = ReturnType<typeof createPluginStartupData>;
