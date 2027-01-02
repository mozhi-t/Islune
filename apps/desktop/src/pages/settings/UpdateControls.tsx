import { Button, Select, SettingGroup, SettingRow } from '@islune/ui';
import type { ComponentProps, ReactNode } from 'react';
import {
  ReleaseNotes,
  UpdateProgress,
  releaseDateLabel,
  type UpdatePreferences,
} from '../../shell/SoftwareUpdate';

export function VersionSettings({
  mobile,
  version,
  description,
  checking,
  disabled,
  check,
}: {
  mobile?: boolean;
  version?: string;
  description: ReactNode;
  checking: boolean;
  disabled: boolean;
  check: () => void;
}) {
  return (
    <SettingGroup title="软件版本">
      <SettingRow
        id={mobile ? 'setting-version' : 'software-update-check'}
        title={version ? '当前版本 ' + version : '当前版本'}
        description={description}
      >
        <Button
          variant="outline"
          outlineTone="accent"
          busy={checking}
          disabled={disabled}
          onClick={check}
        >
          检查更新
        </Button>
      </SettingRow>
    </SettingGroup>
  );
}

const sources = [
  ['checkSource', '更新检查源', 'software-update-check-source', 'setting-update-source'],
  ['downloadSource', '安装包下载源', 'software-update-download-source', 'setting-download-source'],
] as const;

export function UpdateSourceSettings({
  mobile,
  channel,
  disabled,
  changeChannel,
  changeSource,
}: {
  mobile?: boolean;
  channel: UpdatePreferences['channel'];
  disabled: boolean;
  changeChannel: (value: UpdatePreferences['channel']) => void;
  changeSource?: (key: 'checkSource' | 'downloadSource') => void;
}) {
  return (
    <>
      {sources.map(([key, title, desktopId, mobileId]) => (
        <SettingRow key={key} id={mobile ? mobileId : desktopId} title={title}>
          <Select
            aria-label={title}
            className="software-update-select"
            value="github"
            disabled={disabled || !changeSource}
            onChange={() => changeSource?.(key)}
          >
            <option value="github">GitHub</option>
          </Select>
        </SettingRow>
      ))}
      <SettingRow
        id={mobile ? 'setting-update-channel' : 'software-update-channel'}
        title="接收的更新类型"
      >
        <Select
          aria-label="接收的更新类型"
          className="software-update-select"
          value={channel}
          disabled={disabled}
          onChange={(event) => changeChannel(event.target.value === 'beta' ? 'beta' : 'stable')}
        >
          <option value="stable">仅正式版</option>
          <option value="beta">正式版+beta版</option>
        </Select>
      </SettingRow>
    </>
  );
}

export function AvailableUpdate({
  version,
  update,
  progress,
  action,
  children,
}: {
  version: string;
  update: {
    beta: boolean;
    releaseDate: string | null;
    changes: ComponentProps<typeof ReleaseNotes>['changes'];
  };
  progress: number | null;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <SettingGroup
      title={version + ' 更新说明'}
      description={releaseDateLabel(update.releaseDate)}
      padded
    >
      <div className="software-update-summary">
        <span className="software-update-channel">{update.beta ? 'Beta 测试版' : '正式版'}</span>
        {action}
      </div>
      {progress !== null && <UpdateProgress value={progress} />}
      {children}
      <ReleaseNotes changes={update.changes} />
    </SettingGroup>
  );
}
