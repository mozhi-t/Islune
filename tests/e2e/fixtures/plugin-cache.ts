import type { Page } from '@playwright/test';

export async function seedPluginCache(page: Page, entries: Record<string, unknown>) {
  await page.evaluate(async (data) => {
    const source = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const { queryClient } = await import(/* @vite-ignore */ source);
    for (const [key, value] of Object.entries(data)) {
      await queryClient.cancelQueries({ queryKey: [key] });
      queryClient.setQueryData([key], value);
    }
  }, entries);
}
