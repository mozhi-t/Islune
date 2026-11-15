export const trashRetentionDays = 30;
export function trashCountdown(
  deletedAt: string,
  now: number,
  retentionDays = trashRetentionDays,
  storedExpiry?: string,
) {
  const expires = storedExpiry
    ? Date.parse(storedExpiry)
    : Date.parse(deletedAt) + retentionDays * 86_400_000;
  if (!Number.isFinite(expires)) return { label: '删除时间未知', expiresAt: null, urgent: false };
  const remaining = expires - now;
  const label =
    remaining <= 0
      ? '已到期，等待清理'
      : remaining >= 86_400_000
        ? `剩余 ${Math.ceil(remaining / 86_400_000)} 天`
        : remaining >= 3_600_000
          ? `剩余 ${Math.ceil(remaining / 3_600_000)} 小时`
          : `剩余 ${Math.ceil(remaining / 60_000)} 分钟`;
  return { label, expiresAt: new Date(expires).toISOString(), urgent: remaining < 86_400_000 };
}
