import { useId, useState, type FormEvent } from 'react';
import { Button, Field, Input, Select, SettingGroup, SettingRow, Sheet, Toggle } from '@islune/ui';

export interface StorageSourceConfig {
  storageSourceName: string;
  endpoint: string;
  region: string;
  bucket: string;
  pathStyle: boolean;
}

export type StorageSourceHealth =
  { state: 'unverified' | 'healthy' } | { state: 'connectionFailed' | 'error'; message: string };

const healthLabels = {
  unverified: '未验证',
  healthy: '正常',
  connectionFailed: '连接失败',
  error: '错误',
};

interface StorageSourceDraft extends StorageSourceConfig {
  editing: boolean;
  driver: string;
  accessKey: string;
  secretKey: string;
}

export function StorageSourceSettings({
  config,
  configured,
  health,
  enabled,
  verified,
  busy,
  verifyDisabled,
  onToggle,
  onDelete,
  onVerify,
  onSave,
}: {
  config: StorageSourceConfig;
  configured: boolean;
  health: StorageSourceHealth;
  enabled: boolean;
  verified: boolean;
  busy: string;
  verifyDisabled: boolean;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
  onVerify: () => void;
  onSave: (
    draft: StorageSourceConfig,
    accessKey: string,
    secretKey: string,
    verify: boolean,
  ) => Promise<void>;
}) {
  const formId = useId();
  const credentialsHeadingId = useId();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState<StorageSourceDraft | null>(null);
  const [error, setError] = useState('');
  const saving = busy === 'save-source' || busy === 'verify-source';
  const sourceName = config.storageSourceName || config.bucket;
  const needsVerification =
    !verified ||
    (!!draft &&
      (draft.endpoint.trim() !== config.endpoint ||
        draft.bucket.trim() !== config.bucket ||
        draft.region.trim() !== config.region ||
        draft.pathStyle !== config.pathStyle ||
        !!draft.accessKey ||
        !!draft.secretKey));
  function open() {
    setError('');
    setDraft({
      editing: configured,
      storageSourceName: configured ? sourceName : '',
      endpoint: config.endpoint,
      region: config.region,
      bucket: config.bucket,
      pathStyle: config.pathStyle,
      driver: configured ? 's3' : '',
      accessKey: '',
      secretKey: '',
    });
    setSheetOpen(true);
  }
  function close() {
    setSheetOpen(false);
    setDraft((current) => current && { ...current, accessKey: '', secretKey: '' });
  }
  function patch(change: Partial<StorageSourceDraft>) {
    setDraft((current) => current && { ...current, ...change });
    setError('');
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || draft.driver !== 's3' || busy) return;
    const { driver: _, editing, accessKey, secretKey, ...source } = draft;
    const name = source.storageSourceName.trim();
    const bucket = source.bucket.trim();
    const region = source.region.trim();
    if (!name || !bucket || !region) {
      setError('请填写配置名称、Region 和 Bucket。');
      return;
    }
    if ((!editing || accessKey || secretKey) && (!accessKey.trim() || !secretKey.trim())) {
      setError('请同时填写 Access Key 和 Secret Key。');
      return;
    }
    const verify = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'verify';
    if (verify && verifyDisabled) return;
    try {
      await onSave(
        { ...source, storageSourceName: name, bucket, region, endpoint: source.endpoint.trim() },
        accessKey,
        secretKey,
        verify,
      );
      close();
      if (verify && needsVerification) onVerify();
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  return (
    <>
      <SettingGroup id="setting-storage-source" title="存储源设置" padded={!configured}>
        {configured ? (
          <>
            <SettingRow
              title={sourceName}
              description={`对象存储（S3） · ${config.bucket} · ${config.region}${enabled ? '' : ' · 已停用'}${verified ? '' : ' · 首次同步完成后自动启用'}`}
            >
              <div className="storage-source-actions">
                <span className="storage-source-health" data-state={health.state} role="status">
                  <span className="storage-source-dot" aria-hidden="true" />
                  {healthLabels[health.state]}
                </span>
                {!verified && (
                  <Button variant="outline" disabled={!!busy || verifyDisabled} onClick={onVerify}>
                    验证
                  </Button>
                )}
                <Button variant="outline" aria-haspopup="dialog" disabled={!!busy} onClick={open}>
                  编辑配置
                </Button>
                <Button
                  variant="outline"
                  outlineTone={enabled ? 'danger' : undefined}
                  aria-haspopup={enabled ? 'dialog' : undefined}
                  busy={busy === 'toggle-source'}
                  disabled={!!busy || (!enabled && !verified)}
                  onClick={() => onToggle(!enabled)}
                >
                  {enabled ? '停用' : '启用'}
                </Button>
                <Button
                  variant="outline"
                  outlineTone="danger"
                  aria-haspopup="dialog"
                  busy={busy === 'delete-source'}
                  disabled={!!busy}
                  onClick={onDelete}
                >
                  删除
                </Button>
              </div>
            </SettingRow>
            {'message' in health && <div className="error-panel">{health.message}</div>}
          </>
        ) : (
          <div className="storage-source-empty">
            <p>当前还未添加任何存储源，暂无法同步数据或进行云端备份。</p>
            <p>
              <Button
                variant="ghost"
                className="storage-source-link"
                aria-label="点击此处立即配置存储源"
                aria-haspopup="dialog"
                disabled={!!busy}
                onClick={open}
              >
                点击此处
              </Button>
              立即配置存储源。
            </p>
          </div>
        )}
      </SettingGroup>
      <Sheet
        closeButtonVariant="outline"
        open={sheetOpen}
        onOpenChange={(next) => {
          if (!next && !saving) close();
        }}
        title={draft?.editing ? '编辑存储源' : '添加存储源'}
        dismissable={!saving}
        className="storage-source-sheet"
        footer={
          <>
            {error && (
              <div className="error-panel storage-source-form-error" role="alert">
                {error}
              </div>
            )}
            <Button variant="outline" disabled={saving} onClick={close}>
              取消
            </Button>
            <Button
              variant="outline"
              form={formId}
              type="submit"
              busy={busy === 'save-source'}
              disabled={!!busy || draft?.driver !== 's3'}
            >
              保存配置
            </Button>
            {needsVerification && (
              <Button
                form={formId}
                type="submit"
                value="verify"
                variant="outline"
                outlineTone="accent"
                busy={busy === 'verify-source'}
                disabled={!!busy || verifyDisabled || draft?.driver !== 's3'}
              >
                保存并验证配置
              </Button>
            )}
          </>
        }
      >
        {draft && (
          <form id={formId} className="storage-source-form" onSubmit={(event) => void save(event)}>
            <Field label="驱动">
              <Select
                disabled={saving}
                value={draft.driver}
                onChange={(e) => patch({ driver: e.target.value })}
              >
                <option value="" disabled>
                  请选择存储驱动
                </option>
                <option value="s3">对象存储（S3）</option>
              </Select>
            </Field>
            {draft.driver === 's3' && (
              <div className="storage-source-details" data-expand={!draft.editing || undefined}>
                <div>
                  <p className="muted storage-source-intro">
                    首次配置同步时，请先在对象存储服务商的控制台新建一个空存储桶。如果已有设备在同步，请使用该设备的存储桶。
                  </p>
                  <Field label="配置名称">
                    <Input
                      required
                      disabled={saving}
                      maxLength={80}
                      value={draft.storageSourceName}
                      onChange={(e) => patch({ storageSourceName: e.target.value })}
                    />
                  </Field>
                  <Field
                    label="Endpoint"
                    hint="使用 AWS S3 默认端点时可留空，其他服务请填写对应的 S3 端点。"
                  >
                    <Input
                      disabled={saving}
                      placeholder="https://s3.example.com"
                      value={draft.endpoint}
                      onChange={(e) => patch({ endpoint: e.target.value })}
                    />
                  </Field>
                  <div className="storage-source-fields">
                    <Field label="Region" hint="存储桶所在的区域。">
                      <Input
                        required
                        disabled={saving}
                        value={draft.region}
                        onChange={(e) => patch({ region: e.target.value })}
                      />
                    </Field>
                    <Field label="Bucket" hint="存放数据的存储桶名称。">
                      <Input
                        required
                        disabled={saving}
                        value={draft.bucket}
                        onChange={(e) => patch({ bucket: e.target.value })}
                      />
                    </Field>
                  </div>
                  <SettingRow
                    title="Path-style 地址"
                    description="将 Bucket 放在 URL 路径中，适用于 MinIO 等兼容服务。"
                  >
                    <Toggle
                      disabled={saving}
                      checked={draft.pathStyle}
                      onChange={(pathStyle) => patch({ pathStyle })}
                    />
                  </SettingRow>
                  <section
                    className="storage-source-credentials"
                    aria-labelledby={credentialsHeadingId}
                  >
                    <h3 id={credentialsHeadingId}>对象存储服务商凭据</h3>
                    <div className="storage-source-fields">
                      <Field label="Access Key">
                        <Input
                          required={!draft.editing}
                          disabled={saving}
                          autoComplete="off"
                          value={draft.accessKey}
                          onChange={(e) => patch({ accessKey: e.target.value })}
                        />
                      </Field>
                      <Field label="Secret Key">
                        <Input
                          required={!draft.editing}
                          disabled={saving}
                          type="password"
                          autoComplete="new-password"
                          value={draft.secretKey}
                          onChange={(e) => patch({ secretKey: e.target.value })}
                        />
                      </Field>
                    </div>
                    <p className="storage-source-credentials-hint">
                      凭据仅保存在此设备上。{draft.editing && '两项留空会沿用已保存的值。'}
                    </p>
                  </section>
                </div>
              </div>
            )}
          </form>
        )}
      </Sheet>
    </>
  );
}
