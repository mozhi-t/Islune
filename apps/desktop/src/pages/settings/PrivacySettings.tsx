import { toast } from '../../services/feedback';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import {
  AlertDialog,
  Button,
  Modal,
  SettingGroup,
  SettingRow,
  Toggle,
  useReducedUiMotion,
} from '@islune/ui';
import StorageMaintenance from '../../app/StorageMaintenance';
import type { StoragePreview } from '../../app/storage-preview';
import { flushAll } from '../../services/autosave';
import { call } from '../../services/core';
import { useDeveloperOptions } from './DeveloperSettings';
import { PrivacyPasswordSettings } from './PrivacyPasswordSettings';

interface PrivacyStatus {
  captureSupported: boolean;
  captureProtected: boolean;
  databaseEncrypted: boolean;
}

interface PreparedOperation {
  token: string;
  preview: boolean;
}

interface Confirmation {
  stage: 'enable' | 'disable' | 'final';
  operation?: PreparedOperation;
}

const statusKey = ['native-privacy-status'];
const confirmationSeconds = 5;

function cancel(operation: PreparedOperation) {
  void call('database_encryption_cancel', { token: operation.token }).catch(console.error);
}

export function PrivacySettings() {
  const desktop = isTauri();
  const queries = useQueryClient();
  const preferences = useQuery({
    queryKey: statusKey,
    queryFn: () => call<PrivacyStatus>('privacy_status'),
    enabled: desktop,
  });
  const previewMode = useDeveloperOptions().data?.preview === true;
  const [capturePreview, setCapturePreview] = useState<boolean>();
  const [encryptionPreview, setEncryptionPreview] = useState<boolean>();
  const [captureBusy, setCaptureBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [seconds, setSeconds] = useState(confirmationSeconds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<StoragePreview>();
  const active = useRef<PreparedOperation | undefined>(undefined);
  const working = useRef(false);
  const mounted = useRef(false);
  const reduceMotion = useReducedUiMotion();
  const stage = confirmation?.stage;
  const token = confirmation?.operation?.token;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) cancel(active.current);
    };
  }, []);

  useEffect(() => {
    if (!token || stage === 'enable') return;
    const deadline = performance.now() + confirmationSeconds * 1000;
    const interval = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) window.clearInterval(interval);
    }, 100);
    return () => window.clearInterval(interval);
  }, [token, stage]);

  async function changeCapture(enabled: boolean) {
    if (captureBusy) return;
    setCaptureBusy(true);
    try {
      const simulated = await call<boolean>('privacy_set_capture_protection', { enabled });
      if (simulated) {
        setCapturePreview(enabled);
      } else {
        queries.setQueryData<PrivacyStatus>(
          statusKey,
          (previous) => previous && { ...previous, captureProtected: enabled },
        );
      }
    } catch (error) {
      toast.danger((error as Error).message);
    } finally {
      setCaptureBusy(false);
    }
  }

  async function openConfirmation(enabled: boolean) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    const next = enabled ? 'enable' : 'disable';
    setSeconds(confirmationSeconds);
    setError(undefined);
    setConfirmation({ stage: next });
    try {
      const operation = await call<PreparedOperation>('database_encryption_prepare', { enabled });
      if (!mounted.current) {
        cancel(operation);
        return;
      }
      active.current = operation;
      setConfirmation({ stage: next, operation });
    } catch (error) {
      if (mounted.current) setError((error as Error).message);
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function dismiss() {
    if (working.current) return;
    if (active.current) cancel(active.current);
    active.current = undefined;
    setConfirmation(undefined);
  }

  async function confirm() {
    const operation = confirmation?.operation;
    if (!operation || working.current || (stage !== 'enable' && seconds)) return;
    working.current = true;
    setBusy(true);
    setError(undefined);
    let leaving = false;
    try {
      if (stage === 'disable') {
        const next = await call<PreparedOperation>('database_encryption_acknowledge', {
          token: operation.token,
        });
        if (!mounted.current) {
          cancel(next);
          return;
        }
        active.current = next;
        setSeconds(confirmationSeconds);
        setConfirmation({ stage: 'final', operation: next });
        return;
      }
      if (!operation.preview) await flushAll();
      if (!mounted.current) return;
      const frame = await call<ArrayBuffer>('storage_begin', {
        token: operation.token,
        reduceMotion,
        preview: operation.preview,
      });
      active.current = undefined;
      if (operation.preview) {
        const enabled = stage === 'enable';
        setPreview({
          kind: enabled ? 'encryptDatabase' : 'decryptDatabase',
          frame,
          reduceMotion,
          onClose: (completed) => {
            if (completed) setEncryptionPreview(enabled);
            setPreview(undefined);
          },
        });
        setConfirmation(undefined);
      } else {
        leaving = true;
      }
    } catch (error) {
      if (mounted.current) {
        setError((error as Error).message);
        if (stage !== 'disable') {
          cancel(operation);
          active.current = undefined;
          if (confirmation) setConfirmation({ stage: confirmation.stage });
        }
      }
    } finally {
      if (!leaving) {
        working.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  }

  const data = preferences.data;
  const enable = stage === 'enable';
  const final = stage === 'final';
  const action = enable ? '加密数据库' : final ? '解密数据库' : '继续';
  return (
    <>
      <SettingGroup
        title="隐私安全"
        footer={
          previewMode
            ? '当前处于预演模式，开关仅演示效果'
            : !desktop || data?.captureSupported === false
              ? '防截屏需要 Windows 10 2004 或更新版本'
              : undefined
        }
      >
        <SettingRow
          id="setting-capture-protection"
          title="防截屏模式"
          description="阻止系统截屏捕获 Islune 窗口"
        >
          <Toggle
            checked={(previewMode ? capturePreview : undefined) ?? data?.captureProtected ?? false}
            disabled={!data || (!previewMode && !data.captureSupported) || captureBusy}
            onChange={changeCapture}
          />
        </SettingRow>
      </SettingGroup>
      <PrivacyPasswordSettings />
      <SettingGroup title="数据安全">
        <SettingRow
          id="setting-database-encryption"
          title="本地数据库加密"
          description="加密本机数据库，防止直接读取其中的记录"
        >
          <Toggle
            checked={
              (previewMode ? encryptionPreview : undefined) ?? data?.databaseEncrypted ?? true
            }
            disabled={!data || busy || !!confirmation || !!preview}
            onChange={openConfirmation}
          />
        </SettingRow>
      </SettingGroup>
      {preferences.isError && (
        <p className="storage-operation-dialog__error" role="alert">
          {(preferences.error as Error).message}
        </p>
      )}
      <AlertDialog>
        <AlertDialog.Backdrop
          isOpen={!!stage}
          isKeyboardDismissDisabled={busy}
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="storage-operation-dialog">
              <AlertDialog.Header>
                {!enable && <AlertDialog.Icon status="danger" />}
                <AlertDialog.Heading>
                  {enable ? '开启本地数据库加密' : final ? '最后确认' : '关闭本地数据库加密'}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body className="storage-operation-dialog__body">
                {confirmation?.operation?.preview && (
                  <p>
                    <strong>动效预演</strong>。本次会模拟转换和重启。
                  </p>
                )}
                {enable ? (
                  <p>
                    Islune
                    将使用现有根秘钥加密本地数据库中的数据。完成后，软件会重新启动。请先保存正在编辑的内容。
                  </p>
                ) : final ? (
                  <>
                    <p>
                      <strong>解密后，能读取数据库文件的人无需根秘钥即可查看其中的数据。</strong>
                    </p>
                    <p>Islune 将进入维护，完成后会重新启动。备份与同步仍使用现有根秘钥。</p>
                  </>
                ) : (
                  <p>
                    关闭后，本地数据库将以明文保存。能读取数据库文件的人可以直接查看其中的数据。
                  </p>
                )}
                {error && (
                  <p className="storage-operation-dialog__error" role="alert">
                    {error}
                  </p>
                )}
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button key={stage} autoFocus disabled={busy} onClick={dismiss}>
                  取消
                </Button>
                <Button
                  variant={enable ? 'primary' : 'danger'}
                  busy={busy}
                  disabled={!token || (!enable && seconds > 0)}
                  onClick={() => void confirm()}
                >
                  {!enable && seconds > 0 ? action + '（' + seconds + ' 秒）' : action}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
      {preview && (
        <Modal>
          <Modal.Backdrop
            isOpen
            isDismissable={false}
            isKeyboardDismissDisabled
            className="storage-preview-backdrop"
          >
            <Modal.Container>
              <Modal.Dialog aria-label="数据库转换动效预演">
                <StorageMaintenance preview={preview} />
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal>
      )}
    </>
  );
}
