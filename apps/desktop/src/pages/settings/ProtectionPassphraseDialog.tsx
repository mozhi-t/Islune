import { useId, useState } from 'react';
import { Button, Dialog, DialogFooter, Field, Input } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { canSavePassphrase, ProtectionPassphraseFields } from './ProtectionPassphraseFields';

type Step = 'setup' | 'verify' | 'change' | 'delete';
type Verification = {
  verificationId: string;
  scope: 'local' | 'cloud' | 'pending';
};

export function ProtectionPassphraseDialog({
  initialStep,
  vaultId,
  cloudEnabled,
  onClose,
  refresh,
}: {
  initialStep: 'setup' | 'verify';
  vaultId: string;
  cloudEnabled: boolean;
  onClose: () => void;
  refresh: () => Promise<unknown>;
}) {
  const notify = useAppStore((store) => store.notify);
  const formId = useId();
  const [step, setStep] = useState<Step>(initialStep);
  const [verification, setVerification] = useState<Verification | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canSubmit = step === 'verify' ? !!passphrase : canSavePassphrase(passphrase, confirmation);

  function moveTo(next: Step) {
    setPassphrase('');
    setConfirmation('');
    setError('');
    setStep(next);
  }

  async function submit() {
    if (busy || (step !== 'delete' && !canSubmit)) return;
    setBusy(true);
    setError('');
    try {
      if (step === 'verify') {
        const verified = await call<Verification>('recovery_verify_passphrase', {
          vaultId,
          passphrase,
        });
        setVerification(verified);
        moveTo('change');
        return;
      }
      if (step === 'setup') {
        const result = await call<{ message: string }>('recovery_set_passphrase', {
          vaultId,
          passphrase,
        });
        notify(result.message);
      } else {
        if (!verification) return;
        await call('recovery_update_passphrase', {
          verificationId: verification.verificationId,
          change: step === 'delete' ? { action: 'delete' } : { action: 'change', passphrase },
        });
        notify(step === 'delete' ? '保护口令已删除' : '保护口令已修改');
      }
      // Refresh before closing so the row already offers the correct next action.
      await refresh();
      onClose();
    } catch (reason) {
      if (step === 'change' || step === 'delete') {
        setVerification(null);
        moveTo('verify');
      } else if (step === 'verify') {
        setPassphrase('');
      }
      setError((reason as Error).message);
      if (step !== 'verify') await refresh();
    } finally {
      setBusy(false);
    }
  }

  const description = {
    setup: cloudEnabled
      ? '根秘钥会先用保护口令加密，再自动备份到已启用的存储源。其他设备可通过保护口令获取根秘钥。'
      : '云端秘钥备份已关闭，保护口令仅用于加密本机的根秘钥副本。',
    verify: '请先验证当前保护口令。验证通过后，可以修改或删除口令。',
    change:
      verification?.scope === 'local'
        ? '仅修改本机的保护口令。已有的云端副本仍需使用原口令。'
        : '新口令将用于加密本机和当前存储源中的根秘钥。请妥善保管新口令。',
    delete:
      verification?.scope === 'cloud'
        ? '将删除本机和当前存储源中的加密根秘钥副本。其他设备将无法再用原口令从此存储源获取根秘钥。'
        : '将删除本机用口令加密的根秘钥副本。其他设备和已有的云端副本不受影响。',
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      closeButtonVariant="outline"
      dismissable={!busy}
      title={
        step === 'setup' ? '设置保护口令' : step === 'delete' ? '删除保护口令？' : '修改保护口令'
      }
      description={description[step]}
    >
      {step === 'delete' ? (
        <>
          <p className="root-key-warning">
            根秘钥、数据库和备份会保留。请先单独保存根秘钥，以便换机时恢复数据。
          </p>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => moveTo('change')}>
              返回
            </Button>
            <Button
              variant="outline"
              outlineTone="danger"
              disabled={busy}
              busy={busy}
              onClick={() => void submit()}
            >
              确认删除口令
            </Button>
          </DialogFooter>
        </>
      ) : (
        <form
          id={formId}
          className="key-protection-form"
          onInput={() => setError('')}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {step === 'verify' ? (
            <Field label="当前保护口令">
              <Input
                type="password"
                autoComplete="off"
                value={passphrase}
                disabled={busy}
                onChange={(event) => setPassphrase(event.target.value)}
              />
            </Field>
          ) : (
            <ProtectionPassphraseFields
              changing={step === 'change'}
              value={passphrase}
              confirmation={confirmation}
              onChange={setPassphrase}
              onConfirm={setConfirmation}
              disabled={busy}
            />
          )}
          <DialogFooter>
            {step === 'change' && (
              <Button
                variant="outline"
                outlineTone="danger"
                className="key-remove-action"
                type="button"
                disabled={busy}
                onClick={() => moveTo('delete')}
              >
                删除口令
              </Button>
            )}
            <Button variant="outline" type="button" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="outline"
              outlineTone="accent"
              form={formId}
              type="submit"
              disabled={busy || !canSubmit}
              busy={busy}
            >
              {step === 'verify' ? '验证口令' : step === 'change' ? '保存新口令' : '保存保护口令'}
            </Button>
          </DialogFooter>
        </form>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </Dialog>
  );
}
