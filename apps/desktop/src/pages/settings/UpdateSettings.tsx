import { isTauri } from '@tauri-apps/api/core';
import { Button, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { AvailableUpdate, UpdateSourceSettings, VersionSettings } from './UpdateControls';
import { displayDesktopVersion } from '../../services/desktop-version';
import { useSoftwareUpdate } from '../../shell/SoftwareUpdate';

export function UpdateSettings() {
  const { status, checking, saving, check, save, show, loadError } = useSoftwareUpdate();
  const preferences = status?.preferences;
  const update = status?.update;
  const downloading = status?.progress != null;
  const busy = saving || downloading || checking;
  const preferenceDisabled = busy || !preferences;
  const message = !isTauri()
    ? '请在桌面应用中检查更新'
    : !checking &&
      (status?.error || loadError || (status?.checked && !update ? '当前已是最新版本' : undefined));

  return (
    <>
      <VersionSettings
        version={status ? displayDesktopVersion(status.currentVersion) : undefined}
        description={message && <span role="status">{message}</span>}
        checking={checking}
        disabled={busy || !isTauri()}
        check={() => void check()}
      />
      <SettingGroup title="更新偏好">
        <UpdateSourceSettings
          disabled={preferenceDisabled}
          channel={preferences?.channel ?? 'stable'}
          changeChannel={(channel) => void save({ channel })}
          changeSource={(key) => void save({ [key]: 'github' })}
        />
        <SettingRow id="software-update-auto-download" title="自动下载安装包">
          <Toggle
            checked={preferences?.autoDownload ?? false}
            disabled={preferenceDisabled}
            onChange={(autoDownload) => save({ autoDownload })}
          />
        </SettingRow>
        <SettingRow
          id="software-update-install-on-exit"
          title="退出时安装更新"
          description="退出 Islune 时下载可用更新，并打开安装包。"
        >
          <Toggle
            checked={preferences?.installOnExit ?? false}
            disabled={preferenceDisabled}
            onChange={(installOnExit) => save({ installOnExit })}
          />
        </SettingRow>
      </SettingGroup>
      {update && (
        <AvailableUpdate
          version={displayDesktopVersion(update.version)}
          update={update}
          progress={status.progress}
          action={
            <Button variant="primary" onClick={show}>
              {status.ready ? '安装更新' : '查看更新'}
            </Button>
          }
        />
      )}
    </>
  );
}
