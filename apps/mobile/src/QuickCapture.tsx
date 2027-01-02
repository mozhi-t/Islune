import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Loading,
  QueryError,
  Select,
  Textarea,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { call, type InstalledPlugin, type Notify } from './api';

export type SharedText = { text: string; tooLarge: boolean; overflow?: boolean };

export function QuickCapture({
  open,
  close,
  plugins,
  manage,
  notify,
  shared,
  consume,
}: {
  open: boolean;
  close: () => void;
  plugins: InstalledPlugin[];
  manage: () => void;
  notify: Notify;
  shared?: SharedText;
  consume: () => void;
}) {
  const client = useQueryClient();
  const [chosen, choose] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const targets = useQuery({
    queryKey: ['capture-targets'],
    queryFn: () => call<{ id: string; name: string }[]>('capture_targets'),
    enabled: open,
    retry: false,
  });
  const available = (targets.data ?? []).filter((target) =>
    plugins.some((plugin) => plugin.enabled && plugin.id === target.id),
  );
  const destination = available.find((item) => item.id === chosen) ?? available[0];
  const target = destination?.id ?? '';

  useEffect(() => {
    if (!shared || !open || busy) return;
    if (shared.overflow) {
      setError('待处理的分享过多，后续内容未接收。请先保存草稿，再重新分享。');
      consume();
    } else if (shared.tooLarge) {
      setError('分享的文字超过 128 KB，请缩短后再分享。');
      consume();
    } else if (!content) {
      setContent(shared.text);
      consume();
    }
  }, [shared, open, busy, content, consume]);

  function dismiss() {
    if (busy) return;
    setError('');
    consume();
    close();
  }
  async function save() {
    if (!destination || busy || !content.trim()) return;
    setBusy(true);
    setError('');
    try {
      await call('capture_create', { target, content });
      setContent('');
      close();
      notify('已保存到' + destination.name);
      void client.invalidateQueries({ queryKey: ['recent-command'] });
    } catch (error) {
      setError((error as Error).message);
      void targets.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      title="快速收集"
      onOpenChange={(v) => {
        if (!v) dismiss();
      }}
    >
      {targets.isPending ? (
        <Loading />
      ) : targets.isError ? (
        <QueryError error={targets.error} retry={targets.refetch} />
      ) : target ? (
        <div className="mobile-capture">
          <Field label="保存到">
            <Select
              aria-label="保存到"
              value={target}
              disabled={busy}
              onChange={(event) => choose(event.target.value)}
            >
              {available.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Textarea
            autoFocus
            aria-label="收集内容"
            placeholder="此刻，你在想什么？"
            rows={4}
            value={content}
            disabled={busy}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !shared) void save();
            }}
          />
          {shared && !shared.overflow && !shared.tooLarge && content && (
            <div className="mobile-share-draft">
              <p>收到新的分享。要添加到当前草稿吗？</p>
              <p className="mobile-secondary">{shared.text.slice(0, 120)}</p>
              <div className="mobile-inline-actions">
                <Button disabled={busy} onClick={consume}>
                  忽略
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setContent(content + '\n' + shared.text);
                    consume();
                  }}
                >
                  添加到草稿
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <p>请先启用支持快速收集的插件，并允许它保存自身数据。</p>
      )}
      {error && (
        <p role="alert" className="mobile-error">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button disabled={busy} onClick={dismiss}>
          取消
        </Button>
        {!targets.isPending && !targets.isError && !target ? (
          <Button
            variant="primary"
            onClick={() => {
              dismiss();
              manage();
            }}
          >
            插件管理
          </Button>
        ) : (
          <Button
            variant="primary"
            busy={busy}
            disabled={!target || !content.trim() || !!shared}
            onClick={() => void save()}
          >
            保存
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
