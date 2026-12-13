import { toast } from '../../services/feedback';
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Dialog, DialogFooter, Select, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { NumberStepper } from '../../components/NumberStepper';
import {
  PrivacyPasswordDialog,
  type PasswordFeedback,
} from '../../components/PrivacyPasswordInput';
import { call } from '../../services/core';
import {
  privacyPasswordKey,
  privacyPasswordIncorrectMessage,
  usePrivacyPasswordStatus,
  type PrivacyPasswordStatus,
  type PrivacyPasswordVerification,
  type PrivacyProtection,
} from '../../services/privacy-password';

const idleOptions = [1, 5, 10, 15, 30, 60];
const maxIdleMinutes = 1440;

export function PrivacyPasswordSettings() {
  const status = usePrivacyPasswordStatus().data;
  const client = useQueryClient();
  const [dialog, setDialog] = useState<'setup' | 'disable'>();
  const [customIdleOpen, setCustomIdleOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const idleMinutes = status?.idleMinutes ?? null;
  const availableIdleOptions =
    idleMinutes !== null && !idleOptions.includes(idleMinutes)
      ? [...idleOptions, idleMinutes].sort((a, b) => a - b)
      : idleOptions;
  const controlsDisabled = !status?.enabled || busy || !!dialog || customIdleOpen;

  async function configure(changes: Partial<PrivacyProtection>) {
    if (!status?.enabled || saving.current) return false;
    const protection: PrivacyProtection = {
      idleMinutes: status.idleMinutes,
      verifyPluginInstall: status.verifyPluginInstall,
      requireOnStartup: status.requireOnStartup,
      ...changes,
    };
    saving.current = true;
    setBusy(true);
    try {
      const next = await call<PrivacyPasswordStatus>('privacy_password_configure', { protection });
      client.setQueryData<PrivacyPasswordStatus>(privacyPasswordKey, (current) =>
        current?.locked ? current : next,
      );
      return true;
    } catch (error) {
      toast.danger((error as Error).message);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function verify(password: string): Promise<PasswordFeedback> {
    const disabling = dialog === 'disable';
    let next: PrivacyPasswordStatus;
    if (disabling) {
      const result = await call<PrivacyPasswordVerification>('privacy_password_disable', {
        password,
      });
      next = result.status;
      if (!result.accepted) {
        return next.locked
          ? { kind: 'complete', complete: () => client.setQueryData(privacyPasswordKey, next) }
          : { kind: 'incorrect', message: privacyPasswordIncorrectMessage(result) };
      }
    } else {
      next = await call<PrivacyPasswordStatus>('privacy_password_set', { password });
    }
    return {
      kind: disabling ? 'complete' : 'success',
      complete: () => {
        client.setQueryData(privacyPasswordKey, next);
        setDialog(undefined);
        if (disabling) toast.success('隐私密码已关闭');
        else toast.success('隐私密码设置成功，请牢记密码');
      },
    };
  }

  return (
    <>
      <SettingGroup title="密码管理">
        <SettingRow
          id="setting-privacy-password"
          title="隐私密码"
          description="设置 6 位数字密码，用于解锁 Islune 和验证操作"
        >
          <Button
            variant="outline"
            aria-label={status?.enabled ? '关闭隐私密码' : undefined}
            disabled={!status || busy || !!dialog || customIdleOpen}
            onClick={() => setDialog(status?.enabled ? 'disable' : 'setup')}
          >
            {status?.enabled ? '关闭' : '设置隐私密码'}
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup
        title="隐私密码保护范围"
        footer={status?.enabled ? undefined : '设置隐私密码后，可选择哪些操作需要验证'}
      >
        <SettingRow
          id="setting-privacy-startup-lock"
          title="启动软件时需要输入密码"
          description="每次启动 Islune 时，先输入密码再进入主界面"
        >
          <Toggle
            checked={status?.requireOnStartup ?? false}
            disabled={controlsDisabled}
            onChange={(requireOnStartup) => configure({ requireOnStartup })}
          />
        </SettingRow>
        <SettingRow
          id="setting-privacy-idle-lock"
          title="无操作时自动锁定"
          description="闲置达到设定时长后，自动锁定 Islune"
        >
          <Select
            className="privacy-idle-select"
            aria-label="自动锁定等待时间"
            disabled={controlsDisabled}
            value={idleMinutes ?? 'off'}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'custom') {
                setCustomIdleOpen(true);
                return;
              }
              void configure({ idleMinutes: value === 'off' ? null : Number(value) });
            }}
          >
            <option value="off">关闭</option>
            {availableIdleOptions.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} 分钟
              </option>
            ))}
            <option value="custom">自定义…</option>
          </Select>
        </SettingRow>
        <SettingRow
          id="setting-privacy-plugin-install"
          title="安装插件时验证密码"
          description="安装官方或第三方插件前，先验证隐私密码"
        >
          <Toggle
            checked={status?.verifyPluginInstall ?? false}
            disabled={controlsDisabled}
            onChange={(verifyPluginInstall) => configure({ verifyPluginInstall })}
          />
        </SettingRow>
      </SettingGroup>
      {customIdleOpen && (
        <Dialog
          closeButtonVariant="outline"
          open
          size="compact"
          title="自定义自动锁定时间"
          description={`输入 1 到 ${maxIdleMinutes} 分钟之间的整数。`}
          onOpenChange={(open) => {
            if (!open && !busy) setCustomIdleOpen(false);
          }}
        >
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const minutes = Number(new FormData(event.currentTarget).get('idleMinutes'));
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxIdleMinutes) return;
              if (await configure({ idleMinutes: minutes })) setCustomIdleOpen(false);
            }}
          >
            <NumberStepper
              label="等待时间（分钟）"
              autoFocus
              isRequired
              name="idleMinutes"
              minValue={1}
              maxValue={maxIdleMinutes}
              defaultValue={idleMinutes ?? 5}
              isDisabled={busy}
              commitBehavior="validate"
              validationBehavior="native"
            />
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setCustomIdleOpen(false)}>
                取消
              </Button>
              <Button type="submit" variant="outline" outlineTone="accent" busy={busy}>
                保存
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
      {dialog && (
        <PrivacyPasswordDialog
          title={dialog === 'disable' ? '关闭隐私密码' : '设置隐私密码'}
          description={
            dialog === 'disable'
              ? '输入当前的隐私密码以关闭保护。'
              : '输入 6 位数字，锁定后用它解锁。请牢记密码。'
          }
          onClose={() => setDialog(undefined)}
          successMessage={dialog === 'setup' ? '隐私密码设置成功' : undefined}
          verify={verify}
        />
      )}
    </>
  );
}
