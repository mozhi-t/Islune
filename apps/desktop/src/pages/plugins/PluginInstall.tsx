import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import { Check, ShieldCheck } from 'lucide-react';
import { Button, Checkbox, Dialog, DialogFooter } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PermissionChoices, PluginIcon } from './PluginControls';
import type { InstalledPlugin, PluginPackage } from './plugin-management';
import { usePluginInstallProtection } from './usePluginInstallProtection';

interface Inspection {
  manifest: PluginPackage['manifest'];
  sha256: string;
  signature: string;
  files: number;
  expandedBytes: number;
  warnings: string[];
}

export function usePluginInstall(
  plugins: InstalledPlugin[],
  allowed: boolean,
  { buttonVariant }: { buttonVariant?: 'outline' } = {},
) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [busy, setBusy] = useState<'inspect' | 'install' | null>(null);
  const [inspection, setInspection] = useState<{ path: string; result: Inspection } | null>(null);
  const [grants, setGrants] = useState<string[]>([]);
  const [unsignedAccepted, setUnsignedAccepted] = useState(false);
  const protection = usePluginInstallProtection();
  const existing =
    inspection && plugins.find((plugin) => plugin.id === inspection.result.manifest.id);

  async function choosePackage(path?: string) {
    if (!allowed || busy) return;
    setBusy('inspect');
    try {
      const selected =
        path ??
        (await open({
          title: '选择 Islune 插件安装包',
          multiple: false,
          filters: [{ name: 'Islune 插件', extensions: ['islune-plugin', 'workspace-plugin'] }],
        }));
      if (typeof selected !== 'string') return;
      const result = await call<Inspection>('plugin_inspect', { path: selected });
      const installed = plugins.find((plugin) => plugin.id === result.manifest.id);
      setGrants(
        installed
          ? (installed.grantedPermissions ?? []).filter((permission) =>
              result.manifest.permissions.some((requested) => requested === permission),
            )
          : result.manifest.permissions.filter((permission) => permission === 'storage.own'),
      );
      setUnsignedAccepted(false);
      setInspection({ path: selected, result });
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function installPackage() {
    if (!inspection || !allowed || busy) return;
    setBusy('install');
    try {
      const installed = await protection.run((password) =>
        call('plugin_install', {
          path: inspection.path,
          permissions: grants,
          allowUnsigned: unsignedAccepted,
          password,
        }),
      );
      if (!installed) return;
      setInspection(null);
      await client.invalidateQueries({ queryKey: ['plugins'] });
      notify(existing ? '插件已更新' : '插件已安装');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(null);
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
          <div className="plugin-install-summary">
            <PluginIcon plugin={inspection.result.manifest} />
            <div>
              <h3>{inspection.result.manifest.name}</h3>
              <p>
                {existing ? `v${existing.version} → ` : ''}v{inspection.result.manifest.version} ·{' '}
                {inspection.result.manifest.author ?? '未提供作者'}
              </p>
              <code>{inspection.result.manifest.id}</code>
            </div>
          </div>
          <p className="muted">{inspection.result.manifest.description}</p>
          <div
            className={`plugin-signature ${inspection.result.signature === 'unsigned' ? 'unsigned' : ''}`}
          >
            <ShieldCheck size={16} />
            <span>
              {inspection.result.signature === 'unsigned'
                ? '此插件没有数字签名，请确认来源。'
                : `签名验证通过 · ${inspection.result.signature.replace('verified:', '')}`}
            </span>
          </div>
          <h3 className="plugin-dialog-subtitle">允许使用的能力</h3>
          <PermissionChoices
            requested={inspection.result.manifest.permissions ?? []}
            selected={grants}
            onChange={setGrants}
            disabled={busy !== null}
          />
          {inspection.result.signature === 'unsigned' && (
            <label className="plugin-permission plugin-unsigned-confirm">
              <Checkbox
                aria-label="我了解此插件未签名，并信任它的来源"
                checked={unsignedAccepted}
                disabled={busy !== null}
                onChange={(e) => setUnsignedAccepted(e.target.checked)}
              />
              <span>我了解此插件未签名，并信任它的来源</span>
            </label>
          )}
          <details className="plugin-package-details">
            <summary>安装包详情</summary>
            <p>
              {inspection.result.files} 个文件 ·{' '}
              {(inspection.result.expandedBytes / 1024 / 1024).toFixed(1)} MiB
            </p>
            <code>SHA-256 {inspection.result.sha256}</code>
          </details>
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
                !allowed ||
                busy !== null ||
                (inspection.result.signature === 'unsigned' && !unsignedAccepted)
              }
              onClick={() => void installPackage()}
            >
              <Check size={15} />
              {existing ? '确认更新' : '确认安装'}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
  return {
    choosePackage,
    dialog: (
      <>
        {dialog}
        {protection.prompt}
      </>
    ),
    busy,
  };
}
