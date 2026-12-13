import { isTauri } from '@tauri-apps/api/core';
import { Button, Select, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { displayDesktopVersion } from '../../services/desktop-version';
import {
  ReleaseNotes,
  UpdateProgress,
  releaseDateLabel,
  useSoftwareUpdate,
} from '../../shell/SoftwareUpdate';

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
      <SettingGroup title="软件版本">
        <SettingRow
          id="software-update-check"
          title={status ? `当前版本 ${displayDesktopVersion(status.currentVersion)}` : '当前版本'}
          description={message && <span role="status">{message}</span>}
        >
          <Button
            variant="outline"
            outlineTone="accent"
            busy={checking}
            disabled={busy || !isTauri()}
            onClick={() => void check()}
          >
            检查更新
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="更新偏好">
        <SettingRow id="software-update-check-source" title="更新检查源">
          <Select
            aria-label="更新检查源"
            className="software-update-select"
            value={preferences?.checkSource ?? 'github'}
            disabled={preferenceDisabled}
            onChange={() => void save({ checkSource: 'github' })}
          >
            <option value="github">GitHub</option>
          </Select>
        </SettingRow>
        <SettingRow id="software-update-download-source" title="安装包下载源">
          <Select
            aria-label="安装包下载源"
            className="software-update-select"
            value={preferences?.downloadSource ?? 'github'}
            disabled={preferenceDisabled}
            onChange={() => void save({ downloadSource: 'github' })}
          >
            <option value="github">GitHub</option>
          </Select>
        </SettingRow>
        <SettingRow id="software-update-channel" title="接收的更新类型">
          <Select
            aria-label="接收的更新类型"
            className="software-update-select"
            value={preferences?.channel ?? 'stable'}
            disabled={preferenceDisabled}
            onChange={(event) =>
              void save({ channel: event.target.value === 'beta' ? 'beta' : 'stable' })
            }
          >
            <option value="stable">仅正式版</option>
            <option value="beta">正式版+beta版</option>
          </Select>
        </SettingRow>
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
        <SettingGroup
          title={`${displayDesktopVersion(update.version)} 更新说明`}
          description={releaseDateLabel(update.releaseDate)}
          padded
        >
          <div className="software-update-summary">
            <span className="software-update-channel">
              {update.beta ? 'Beta 测试版' : '正式版'}
            </span>
            <Button variant="primary" onClick={show}>
              {status.ready ? '安装更新' : '查看更新'}
            </Button>
          </div>
          {status.progress !== null && <UpdateProgress value={status.progress} />}
          <ReleaseNotes changes={update.changes} />
        </SettingGroup>
      )}
    </>
  );
}
