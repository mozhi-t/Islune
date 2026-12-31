import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  Button,
  Field,
  Input,
  Select,
  SegmentedControl,
  SettingGroup,
  SettingRow,
  Sheet,
  Toggle,
} from '@islune/ui';
import {
  defaultConnection,
  r2AccountId,
  r2Endpoint,
  storageLocation,
  storageProviderFor,
  storageProviders,
  type StorageConnection,
  type StorageProvider,
} from './storage-providers';

export interface StorageSourceConfig extends StorageConnection {
  storageSourceName: string;
  bucket: string;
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
  provider: StorageProvider | null;
  accountId: string;
  accessKey: string;
  secretKey: string;
}

interface EditorProps {
  config: StorageSourceConfig;
  configured: boolean;
  verified: boolean;
  busy: string;
  verifyDisabled: boolean;
  onVerify: () => void;
  onSave: (
    draft: StorageSourceConfig,
    accessKey: string,
    secretKey: string,
    verify: boolean,
  ) => Promise<void>;
}

export function StorageSourceSettings({
  health,
  enabled,
  onToggle,
  onDelete,
  ...editor
}: EditorProps & {
  health: StorageSourceHealth;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  const { config, configured, verified, busy, verifyDisabled, onVerify } = editor;
  const sourceName = config.storageSourceName || config.bucket;
  const savedProvider = storageProviderFor(config);
  const sourceType = savedProvider.id === 'custom' ? '对象存储（S3）' : savedProvider.name;
  const sourceRegion = storageLocation(savedProvider, config)?.code ?? config.region;
  const description = [
    sourceName !== sourceType && sourceType,
    config.bucket,
    sourceRegion,
    !enabled && '已停用',
    !verified && '首次同步完成后自动启用',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <StorageSourceEditor {...editor}>
      {(open) => (
        <SettingGroup id="setting-storage-source" title="存储源设置" padded={!configured}>
          {configured ? (
            <>
              <SettingRow title={sourceName} description={description}>
                <div className="storage-source-actions">
                  <span className="storage-source-health" data-state={health.state} role="status">
                    <span className="storage-source-dot" aria-hidden="true" />
                    {healthLabels[health.state]}
                  </span>
                  {!verified && (
                    <Button
                      variant="outline"
                      disabled={!!busy || verifyDisabled}
                      onClick={onVerify}
                    >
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
      )}
    </StorageSourceEditor>
  );
}

export function StorageSourceEditor({
  config,
  configured,
  verified,
  busy,
  verifyDisabled,
  onVerify,
  onSave,
  children,
  verifyOnly = false,
  defaultOpen = false,
  preview,
}: EditorProps & {
  children: (open: () => void) => ReactNode;
  verifyOnly?: boolean;
  defaultOpen?: boolean;
  preview?: { existing: boolean; onChange: (existing: boolean) => void };
}) {
  const sourceName = config.storageSourceName || config.bucket;
  const savedProvider = storageProviderFor(config);
  const formId = useId();
  const credentialsHeadingId = useId();
  const [sheetOpen, setSheetOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState<StorageSourceDraft | null>(() =>
    defaultOpen ? createDraft() : null,
  );
  const [error, setError] = useState('');
  const saving = busy === 'save-source' || busy === 'verify-source';
  const provider = draft?.provider;
  const needsCredentials =
    !draft?.editing ||
    provider?.id !== savedProvider.id ||
    (provider?.id === 'r2' && draft.endpoint !== config.endpoint);
  const credentialPlaceholder = needsCredentials ? undefined : '留空沿用原值';
  const needsVerification =
    !verified ||
    (!!draft &&
      (draft.endpoint.trim() !== config.endpoint ||
        draft.bucket.trim() !== config.bucket ||
        draft.region.trim() !== config.region ||
        draft.pathStyle !== config.pathStyle ||
        !!draft.accessKey ||
        !!draft.secretKey));
  function createDraft(): StorageSourceDraft {
    if (preview) {
      const provider = storageProviders[0];
      return {
        ...defaultConnection(provider),
        editing: false,
        storageSourceName: '演示存储源',
        provider,
        bucket: 'islune-demo',
        accountId: '',
        accessKey: 'demo',
        secretKey: 'demo',
      };
    }
    return {
      editing: configured,
      storageSourceName: configured ? sourceName : '',
      endpoint: config.endpoint,
      region: config.region,
      bucket: config.bucket,
      pathStyle: config.pathStyle,
      provider: configured ? savedProvider : null,
      accountId: configured ? r2AccountId(config.endpoint) : '',
      accessKey: '',
      secretKey: '',
    };
  }
  function open() {
    setError('');
    setDraft(createDraft());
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
  function selectProvider(id: string) {
    const next = storageProviders.find((item) => item.id === id);
    if (!draft || !next || next.id === provider?.id) return;
    const autoName = !draft.storageSourceName.trim() || draft.storageSourceName === provider?.name;
    patch({
      ...defaultConnection(next),
      provider: next,
      storageSourceName: autoName ? next.name : draft.storageSourceName,
      accountId: '',
      bucket: '',
      accessKey: '',
      secretKey: '',
    });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !provider || busy) return;
    const { accessKey, secretKey, pathStyle } = draft;
    const name = draft.storageSourceName.trim();
    const bucket = draft.bucket.trim();
    const region = draft.region.trim();
    const endpoint = draft.endpoint.trim();
    if (provider.id === 'r2' && !endpoint) {
      setError('请填写 Cloudflare 控制台中的 32 位十六进制账户 ID。');
      return;
    }
    if (!name || !bucket || !region) {
      setError(!name ? '请填写配置名称。' : !bucket ? '请填写存储桶名称。' : '请填写 Region。');
      return;
    }
    if ((needsCredentials || accessKey || secretKey) && (!accessKey.trim() || !secretKey.trim())) {
      setError('请同时填写 Access Key 和 Secret Key。');
      return;
    }
    const verify =
      verifyOnly ||
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'verify';
    if (verify && verifyDisabled) return;
    try {
      await onSave(
        { storageSourceName: name, bucket, region, endpoint, pathStyle },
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
      {children(open)}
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
            {!verifyOnly && (
              <Button
                variant="outline"
                form={formId}
                type="submit"
                busy={busy === 'save-source'}
                disabled={!!busy || !provider}
              >
                保存配置
              </Button>
            )}
            {needsVerification && (
              <Button
                form={formId}
                type="submit"
                value="verify"
                variant="outline"
                outlineTone="accent"
                busy={busy === 'verify-source'}
                disabled={!!busy || verifyDisabled || !provider}
              >
                保存并验证配置
              </Button>
            )}
          </>
        }
      >
        {draft && (
          <form id={formId} className="storage-source-form" onSubmit={(event) => void save(event)}>
            {preview && (
              <SettingRow title="预演场景" description="请使用演示凭据，不会连接存储服务。">
                <SegmentedControl
                  label="预演场景"
                  value={preview.existing ? 'existing' : 'empty'}
                  options={[
                    { value: 'empty', label: '空存储桶' },
                    { value: 'existing', label: '已有数据' },
                  ]}
                  onValueChange={(v) => preview.onChange(v === 'existing')}
                />
              </SettingRow>
            )}
            <Field label="存储源">
              <Select
                disabled={saving}
                placeholder="请选择存储源"
                value={provider?.id ?? ''}
                onChange={(e) => selectProvider(e.target.value)}
              >
                {storageProviders.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            {provider && (
              <div className="storage-source-details" data-expand={!draft.editing || undefined}>
                <div>
                  {provider.locations && provider.locations.length > 1 && (
                    <Field label="存储区域">
                      <Select
                        disabled={saving}
                        value={storageLocation(provider, draft)?.code}
                        onChange={(e) => {
                          const location = provider.locations?.find(
                            ({ code }) => code === e.target.value,
                          );
                          if (location) patch(location.connection);
                        }}
                      >
                        {provider.locations.map(({ code, label }) => (
                          <option key={code} value={code}>
                            {label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                  {provider.id === 'r2' && (
                    <Field label="账户 ID">
                      <Input
                        required
                        disabled={saving}
                        placeholder="Cloudflare 控制台中的 32 位账户 ID"
                        autoComplete="off"
                        value={draft.accountId}
                        onChange={(e) =>
                          patch({ accountId: e.target.value, endpoint: r2Endpoint(e.target.value) })
                        }
                      />
                    </Field>
                  )}
                  <div className="storage-source-fields">
                    <Field label="配置名称">
                      <Input
                        required
                        disabled={saving}
                        maxLength={80}
                        value={draft.storageSourceName}
                        onChange={(e) => patch({ storageSourceName: e.target.value })}
                      />
                    </Field>
                    <Field label="存储桶（Bucket）">
                      <Input
                        required
                        disabled={saving}
                        placeholder={provider.bucketPlaceholder}
                        value={draft.bucket}
                        onChange={(e) => patch({ bucket: e.target.value })}
                      />
                    </Field>
                  </div>
                  {!draft.editing && (
                    <p className="muted storage-source-intro">
                      首次配置同步时，请先新建一个空存储桶。已有设备在同步时，请使用同一个桶。
                    </p>
                  )}
                  {provider.id === 'custom' && (
                    <>
                      <div className="storage-source-fields">
                        <Field label="Endpoint" hint="仅 AWS 默认端点可留空。">
                          <Input
                            disabled={saving}
                            placeholder="https://s3.example.com"
                            value={draft.endpoint}
                            onChange={(e) => patch({ endpoint: e.target.value })}
                          />
                        </Field>
                        <Field label="Region">
                          <Input
                            required
                            disabled={saving}
                            value={draft.region}
                            onChange={(e) => patch({ region: e.target.value })}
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
                    </>
                  )}
                  <section
                    className="storage-source-credentials"
                    aria-labelledby={credentialsHeadingId}
                    aria-description={provider.credentialsHint}
                  >
                    <h3 id={credentialsHeadingId}>访问凭据</h3>
                    <div className="storage-source-fields">
                      <Field label="Access Key">
                        <Input
                          required={needsCredentials}
                          disabled={saving}
                          placeholder={credentialPlaceholder}
                          autoComplete="off"
                          value={draft.accessKey}
                          onChange={(e) => patch({ accessKey: e.target.value })}
                        />
                      </Field>
                      <Field label="Secret Key">
                        <Input
                          required={needsCredentials}
                          disabled={saving}
                          placeholder={credentialPlaceholder}
                          type="password"
                          autoComplete="new-password"
                          value={draft.secretKey}
                          onChange={(e) => patch({ secretKey: e.target.value })}
                        />
                      </Field>
                    </div>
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
