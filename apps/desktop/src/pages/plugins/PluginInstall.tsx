import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import { Check, ShieldCheck } from 'lucide-react';
import { Button, Checkbox, Dialog, DialogFooter, SettingRow, Switch } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PermissionChoices, PluginIcon } from './PluginControls';
import type { InstalledPlugin, PluginPackage, CatalogOffer } from './plugin-management';
import { usePluginInstallProtection } from './usePluginInstallProtection';

export interface PluginInspection {
  managed: boolean;
  manifest: PluginPackage['manifest'];
  sha256: string;
  signature: string;
  files: number;
  expandedBytes: number;
  warnings: string[];
  previousPermissions?: string[];
}

export function initialPluginPermissions(result: PluginInspection, plugins: InstalledPlugin[]) {
  const installed = plugins.find((plugin) => plugin.id === result.manifest.id);
  // An empty saved list means the user disabled all grants.
  const previous =
    result.previousPermissions ?? (installed ? (installed.grantedPermissions ?? []) : undefined);
  return result.manifest.permissions.filter(
    (permission) => previous === undefined || previous.includes(permission),
  );
}

function PluginPackageSummary({
  result,
  previousVersion,
}: {
  result: PluginInspection;
  previousVersion?: string;
}) {
  return (
    <>
      <div className="plugin-install-summary">
        <PluginIcon plugin={result.manifest} />
        <div>
          <h3>{result.manifest.name}</h3>
          <p>
            {previousVersion ? `v${previousVersion} → ` : ''}v{result.manifest.version} ·{' '}
            {result.manifest.author ?? '未提供作者'}
          </p>
          <code>{result.manifest.id}</code>
        </div>
      </div>
      <p className="muted">{result.manifest.description}</p>
      <div className={`plugin-signature ${result.signature === 'unsigned' ? 'unsigned' : ''}`}>
        <ShieldCheck size={16} />
        <span>
          {result.signature === 'unsigned'
            ? result.warnings?.join(' ') || '此插件没有数字签名，请确认来源。'
            : `签名验证通过 · ${result.signature.replace('verified:', '')}`}
        </span>
      </div>
    </>
  );
}

function PluginPackageDetails({ result }: { result: PluginInspection }) {
  return (
    <details className="plugin-package-details">
      <summary>安装包详情</summary>
      <p>
        {result.files} 个文件 · {(result.expandedBytes / 1024 / 1024).toFixed(1)} MiB
      </p>
      <code>SHA-256 {result.sha256}</code>
    </details>
  );
}

export function PluginReview({
  result,
  previousVersion,
  mobile,
  busy,
  grants,
  setGrants,
  unsignedAccepted,
  setUnsignedAccepted,
}: {
  result: PluginInspection;
  previousVersion?: string;
  mobile?: boolean;
  busy: boolean;
  grants: string[];
  setGrants: (permissions: string[]) => void;
  unsignedAccepted: boolean;
  setUnsignedAccepted: (value: boolean) => void;
}) {
  return (
    <>
      <PluginPackageSummary result={result} previousVersion={previousVersion} />
      {busy && mobile && (
        <p role="status">正在校验安装包、编译插件并准备本地数据。首次安装可能需要一些时间。</p>
      )}
      {result.signature !== 'unsigned' &&
        result.warnings?.map((text) => (
          <p key={text} role="note">
            {text}
          </p>
        ))}
      <h3 className="plugin-dialog-subtitle">允许使用的能力</h3>
      <PermissionChoices
        mobile={mobile}
        requested={result.manifest.permissions ?? []}
        selected={grants}
        onChange={setGrants}
        disabled={busy}
      />
      {result.signature === 'unsigned' &&
        (mobile ? (
          <SettingRow title="安装未签名的插件" description="请确认你信任此插件的来源。">
            <Switch
              aria-label="确认安装未签名插件"
              checked={unsignedAccepted}
              disabled={busy}
              onChange={(event) => setUnsignedAccepted(event.target.checked)}
            />
          </SettingRow>
        ) : (
          <label className="plugin-permission plugin-unsigned-confirm">
            <Checkbox
              aria-label="我了解此插件未签名，并信任它的来源"
              checked={unsignedAccepted}
              disabled={busy}
              onChange={(event) => setUnsignedAccepted(event.target.checked)}
            />
            <span>我了解此插件未签名，并信任它的来源</span>
          </label>
        ))}
      <PluginPackageDetails result={result} />
    </>
  );
}

export function usePluginInstall(
  plugins: InstalledPlugin[],
  allowed: boolean,
  { buttonVariant, mobile }: { buttonVariant?: 'outline'; mobile?: boolean } = {},
) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [operation, setOperation] = useState<
    { action: 'inspect'; offerId?: string } | { action: 'install' }
  >();
  const busy = operation?.action ?? null;
  const [inspection, setInspection] = useState<{ path?: string; result: PluginInspection } | null>(
    null,
  );
  const [grants, setGrants] = useState<string[]>([]);
  const [unsignedAccepted, setUnsignedAccepted] = useState(false);
  const protection = usePluginInstallProtection();
  const existing =
    inspection && plugins.find((plugin) => plugin.id === inspection.result.manifest.id);

  async function choosePackage(source?: string | CatalogOffer) {
    const offer = typeof source === 'object' ? source : undefined;
    if ((!offer && !allowed) || busy) return;
    setOperation({ action: 'inspect', offerId: offer?.id });
    try {
      const path = offer
        ? undefined
        : typeof source === 'string'
          ? source
          : await open({
              title: '选择 Islune 插件安装包',
              multiple: false,
              filters: [{ name: 'Islune 插件', extensions: ['islune-plugin'] }],
            });
      if (!offer && typeof path !== 'string') return;
      const result = offer
        ? await call<PluginInspection>('plugin_catalog_inspect', {
            id: offer.id,
            sha256: offer.sha256,
          })
        : await call<PluginInspection>('plugin_inspect', { path });
      setGrants(initialPluginPermissions(result, plugins));
      setUnsignedAccepted(false);
      setInspection({ path: path ?? undefined, result });
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setOperation(undefined);
    }
  }

  async function installPackage() {
    if (!inspection || (inspection.path && !allowed) || busy) return;
    setOperation({ action: 'install' });
    try {
      const installed = await protection.run((password) => {
        const args = { permissions: grants, password, sha256: inspection.result.sha256 };
        return inspection.path
          ? call('plugin_install', {
              ...args,
              path: inspection.path,
              allowUnsigned: unsignedAccepted,
            })
          : call('plugin_catalog_install', args);
      });
      if (!installed) return;
      setInspection(null);
      await client.invalidateQueries({ queryKey: ['plugins'] });
      notify(existing ? '插件已更新' : '插件已安装');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setOperation(undefined);
    }
  }

  const dialog = (
    <Dialog
      closeButtonVariant={buttonVariant}
      open={!!inspection}
      onOpenChange={(value) => {
        if (!value && busy !== 'install') setInspection(null);
      }}
      title={existing ? '更新插件' : '安装插件'}
      description="核对来源与权限后，安装到当前应用。"
    >
      {inspection && (
        <>
          <PluginReview
            result={inspection.result}
            previousVersion={existing?.version}
            mobile={mobile}
            busy={busy !== null}
            grants={grants}
            setGrants={setGrants}
            unsignedAccepted={unsignedAccepted}
            setUnsignedAccepted={setUnsignedAccepted}
          />
          <DialogFooter>
            <Button
              variant={buttonVariant}
              disabled={busy !== null}
              onClick={() => setInspection(null)}
            >
              取消
            </Button>
            <Button
              variant={buttonVariant ?? 'primary'}
              outlineTone={buttonVariant ? 'accent' : undefined}
              busy={busy === 'install'}
              disabled={
                (!!inspection.path && !allowed) ||
                busy !== null ||
                (inspection.result.signature === 'unsigned' && !unsignedAccepted)
              }
              onClick={() => void installPackage()}
            >
              {busy !== 'install' && <Check size={15} />}
              {existing ? '确认更新' : '确认安装'}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
  return {
    choosePackage,
    inspectingOffer: operation?.action === 'inspect' ? operation.offerId : undefined,
    dialog: (
      <>
        {dialog}
        {protection.prompt}
      </>
    ),
    busy,
  };
}
