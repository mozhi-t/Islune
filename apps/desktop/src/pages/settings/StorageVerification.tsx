import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Button, Dialog, DialogFooter, Field, Input, ProgressBar } from '@islune/ui';
import { RootKeyText, needsProtectionPassphrase } from '../../components/RootKeyText';
import { canSavePassphrase, ProtectionPassphraseFields } from './ProtectionPassphraseFields';
import { StorageDigits } from '../../components/StorageDigits';
import { call } from '../../services/core';
import { flushAll } from '../../services/autosave';

const steps = {
  connection: ['验证连接', '请检查服务地址、网络、存储桶区域和凭据权限。'],
  bucket: ['检查存储桶内容', '请使用空存储桶，或核对其他 Islune 设备使用的存储桶。'],
  initialize: ['创建 Islune 存储目录', '请检查凭据是否有权限创建、读取和删除存储对象。'],
  seed: ['准备补传本机数据', '请检查记录大小，或先处理原存储源中尚未应用的记录。'],
  key: ['验证根秘钥', '请从使用此存储桶的 Islune 设备重新复制完整根秘钥，或检查保护口令。'],
  syncCheck: ['检查同步目录', '请检查凭据的列举和读取权限。'],
  checkRoot: ['检查客户端根秘钥', '请确认系统凭据存储可用，并核对根秘钥来自此存储桶。'],
  changeRoot: ['迁移本地数据库并更换根秘钥', '请检查本地磁盘空间和数据目录的访问权限。'],
  previewRestart: ['模拟重启并准备首次同步', ''],
  syncPlan: ['准备首次同步', '请检查对象存储连接和访问权限。'],
  trySnapshot: ['正在尝试从快照同步', '请检查快照目录的读取权限。'],
  downloadSnapshot: ['下载云端快照', '请检查网络、读取权限和本地磁盘空间。'],
  applySnapshot: ['校验并载入快照', '请检查本地磁盘空间。'],
  resumeSnapshot: ['从快照游标继续同步', '请检查对象存储连接和访问权限。'],
  tryBackup: ['正在尝试从备份同步', '请检查备份目录的读取权限。'],
  downloadBootstrapBackup: ['下载云端备份', '请检查网络、读取权限和本地磁盘空间。'],
  applyBootstrapBackup: ['校验并恢复备份数据', '请检查本地磁盘空间。'],
  resumeBackup: ['从备份游标继续同步', '请检查对象存储连接和访问权限。'],
  replayLogs: ['准备从历史变更同步', '请检查网络和同步目录的读取权限。'],
  syncAttachments: ['下载附件', '请检查网络、存储对象读取权限及本地磁盘空间。'],
  firstSync: ['同步云端数据', '请检查网络和存储对象权限。重新同步会继续处理未完成的数据。'],
  mergeLocal: ['比较本地和云端记录', '请确认相关插件已升级，本地记录会保留以便重试。'],
  uploadAttachments: ['上传本地附件', '请检查网络、存储对象写入权限和附件状态。'],
  uploadLocal: ['上传合并后的记录', '请检查网络和存储对象写入权限。重试将继续上传。'],
  passphrase: ['设置保护口令', '请检查存储桶的写入权限，并确认是否已在其他设备设置保护口令。'],
} as const;

type Step = keyof typeof steps;
type SyncMethod = 'A' | 'B' | 'C';
const syncMethods: Partial<Record<Step, SyncMethod>> = {
  trySnapshot: 'A',
  downloadSnapshot: 'A',
  applySnapshot: 'A',
  resumeSnapshot: 'A',
  tryBackup: 'B',
  downloadBootstrapBackup: 'B',
  applyBootstrapBackup: 'B',
  resumeBackup: 'B',
  replayLogs: 'C',
};
interface Progress {
  step: Step;
  method?: SyncMethod;
  count?: [completed: number, total: number] | null;
  previousCount?: number;
}
type LocalDataChoice = 'merge' | 'discard';
type Confirm = {
  state: 'confirmSync';
  vaultId: string;
  changesRoot: boolean;
  hasLocalData?: boolean;
};
type Outcome =
  | { state: 'ready' | 'restarting' | 'alreadyVerified' }
  | { state: 'synced'; conflicts: number }
  | { state: 'recoveryKey'; vaultId: string }
  | Confirm;
type Request =
  | { action: 'begin' | 'resume' | 'retryMigration' }
  | {
      action: 'recoveryKey';
      vaultId: string;
      recoveryKey: string;
      passphrase: string | null;
      useCloudPassphrase: boolean;
    }
  | { action: 'confirmSync'; vaultId: string; changesRoot: boolean; localData?: LocalDataChoice }
  | { action: 'setPassphrase'; passphrase: string };
type View =
  | { kind: 'progress' }
  | { kind: 'key'; vaultId: string }
  | { kind: 'confirm'; outcome: Confirm }
  | {
      kind: 'complete';
      synchronized: boolean;
      conflicts?: number;
      passphraseSaved?: boolean;
      alreadyVerified?: boolean;
    }
  | { kind: 'passphrase'; synchronized: boolean; conflicts?: number }
  | { kind: 'failed'; message: string; retry: () => void };
interface Adoption {
  paired?: boolean;
  id: string;
  phase: 'queued' | 'ready' | 'failed' | 'complete';
  message: string | null;
}

const previewKey = 'ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-');
const previewPassphrase = 'Islune-Demo-Passphrase';

async function runPreview(
  request: Request,
  update: (progress: Progress) => void,
  clone: boolean,
  empty: boolean,
): Promise<Outcome> {
  async function stage(step: Step, count?: Progress['count'], duration = 400) {
    update({ step, count });
    await new Promise((resolve) => window.setTimeout(resolve, duration));
  }

  switch (request.action) {
    case 'begin':
      await stage('connection');
      await stage('bucket');
      if (empty) {
        await stage('initialize');
        await stage('seed');
        return { state: 'ready' };
      }
      return { state: 'recoveryKey', vaultId: 'verification-preview' };
    case 'recoveryKey':
      await stage('key');
      if (
        request.useCloudPassphrase
          ? request.passphrase !== previewPassphrase
          : request.recoveryKey !== previewKey
      ) {
        throw new Error('演示根秘钥不匹配。请填入演示值后重试。');
      }
      await stage('syncCheck');
      await stage('checkRoot');
      return {
        state: 'confirmSync',
        vaultId: request.vaultId,
        changesRoot: true,
        hasLocalData: true,
      };
    case 'confirmSync':
      await stage('changeRoot', undefined, 650);
      if (clone) await stage('previewRestart', undefined, 650);
      await stage('trySnapshot');
      await stage('downloadSnapshot');
      await stage('applySnapshot');
      await stage('syncAttachments');
      for (const completed of [0, 52, 318, 641, 927, 1123]) {
        await stage('firstSync', [completed, 1123], 200);
      }
      if (request.localData === 'merge') {
        await stage('mergeLocal');
        await stage('uploadAttachments');
        for (const completed of [0, 14, 36]) {
          await stage('uploadLocal', [completed, 36], 200);
        }
      }
      return { state: 'synced', conflicts: request.localData === 'merge' ? 2 : 0 };
    case 'setPassphrase':
      await stage('passphrase');
      return { state: 'ready' };
    case 'retryMigration':
    case 'resume':
      return { state: 'ready' };
  }
}

export function StorageVerification({
  resume = false,
  preview = false,
  cloudKeyBackupEnabled = true,
  passphraseSet = false,
  onClose,
  onRefresh,
  onVerified,
}: {
  resume?: boolean;
  preview?: boolean | 'empty' | { clone: LocalDataChoice };
  cloudKeyBackupEnabled?: boolean;
  passphraseSet?: boolean;
  onClose: () => void;
  onRefresh?: () => void;
  onVerified?: () => void;
}) {
  const clonePreview = typeof preview === 'object' ? preview.clone : undefined;
  const running = useRef(false);
  const started = useRef(false);
  const job = useRef<string>(crypto.randomUUID());
  const [paired, setPaired] = useState(false);
  const [view, setView] = useState<View>({ kind: 'progress' });
  const [exitProtected, setExitProtected] = useState(resume);
  const [exitWarning, setExitWarning] = useState('');
  const [progress, setProgress] = useState<Progress>({
    step: resume ? 'changeRoot' : 'connection',
  });
  const [recoveryKey, setRecoveryKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [useCloudPassphrase, setUseCloudPassphrase] = useState(false);
  const protectedKey = !useCloudPassphrase && needsProtectionPassphrase(recoveryKey);
  const reduced =
    useReducedMotion() || document.documentElement.classList.contains('reduce-motion');

  async function execute(request: Request) {
    if (running.current) return;
    running.current = true;
    const synchronized =
      view.kind === 'passphrase' ? view.synchronized : request.action !== 'begin';
    const conflicts = view.kind === 'passphrase' ? view.conflicts : undefined;
    if (request.action === 'confirmSync' || request.action === 'retryMigration')
      setExitProtected(true);
    setView({ kind: 'progress' });
    setRecoveryKey('');
    setPassphrase('');
    setConfirmation('');
    const initialStep =
      request.action === 'begin'
        ? 'connection'
        : request.action === 'recoveryKey'
          ? 'key'
          : request.action === 'setPassphrase'
            ? 'passphrase'
            : request.action === 'confirmSync' && request.changesRoot
              ? 'checkRoot'
              : request.action === 'retryMigration'
                ? 'changeRoot'
                : 'syncPlan';
    setProgress({ step: initialStep });
    let unsubscribe: (() => void) | undefined;
    try {
      const update = (next: Progress) => {
        if (request.action === 'begin' && (next.step === 'initialize' || next.step === 'key')) {
          setExitProtected(true);
        }
        setProgress((previous) => ({
          ...next,
          method: syncMethods[next.step] ?? previous.method,
          previousCount: previous.step === next.step ? previous.count?.[0] : undefined,
        }));
      };
      let outcome: Outcome;
      if (preview) {
        outcome = await runPreview(request, update, !!clonePreview, preview === 'empty');
      } else {
        unsubscribe = await listen<Progress & { id: string }>(
          'storage-verification-progress',
          ({ payload }) => {
            if (job.current === payload.id) update(payload);
          },
        );
        if (request.action === 'confirmSync' && request.changesRoot) await flushAll();
        outcome = await call<Outcome>('storage_verify', { jobId: job.current, request });
      }
      if (outcome.state === 'recoveryKey') setView({ kind: 'key', vaultId: outcome.vaultId });
      if (outcome.state === 'confirmSync') setView({ kind: 'confirm', outcome });
      if (outcome.state === 'recoveryKey' || outcome.state === 'confirmSync')
        setExitProtected(true);
      if (
        outcome.state === 'ready' ||
        outcome.state === 'alreadyVerified' ||
        outcome.state === 'synced'
      ) {
        setExitProtected(false);
        setExitWarning('');
        onVerified?.();
        setView({
          kind: 'complete',
          synchronized: outcome.state === 'synced' || synchronized,
          conflicts: outcome.state === 'synced' ? outcome.conflicts : conflicts,
          alreadyVerified: outcome.state === 'alreadyVerified',
          passphraseSaved: request.action === 'setPassphrase',
        });
      }
    } catch (error) {
      const retry =
        request.action === 'recoveryKey'
          ? () => setView({ kind: 'key', vaultId: request.vaultId })
          : request.action === 'setPassphrase'
            ? () => setView({ kind: 'passphrase', synchronized, conflicts })
            : () => void execute(request);
      setView({ kind: 'failed', message: (error as Error).message, retry });
    } finally {
      unsubscribe?.();
      running.current = false;
      if (!preview) onRefresh?.();
    }
  }

  useEffect(() => {
    if (preview) return;
    let live = true;
    const warning = listen<string>('storage-verification-exit-blocked', ({ payload }) => {
      if (live) setExitWarning(payload);
    });
    return () => {
      live = false;
      void warning.then((unsubscribe) => unsubscribe()).catch(() => {});
    };
  }, [preview]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (clonePreview) {
      void execute({
        action: 'confirmSync',
        changesRoot: true,
        vaultId: 'clone-preview',
        localData: clonePreview,
      });
      return;
    }
    if (preview || !resume) {
      void execute({ action: 'begin' });
      return;
    }
    async function resumeAdoption() {
      try {
        const adoption = await call<Adoption | null>('storage_adoption_status');
        if (!adoption) {
          onClose();
          return;
        }
        job.current = adoption.id;
        setPaired(!!adoption.paired);
        if (adoption.phase === 'ready') void execute({ action: 'resume' });
        if (adoption.phase === 'complete') {
          onVerified?.();
          setExitProtected(false);
          setView({ kind: 'complete', synchronized: true });
        }
        if (adoption.phase === 'failed' || adoption.phase === 'queued') {
          setView({
            kind: 'failed',
            message: adoption.message || '数据库迁移尚未完成。',
            retry:
              adoption.paired && adoption.phase === 'failed'
                ? () => void execute({ action: 'retryMigration' })
                : () =>
                    void call('storage_adoption_dismiss', { jobId: job.current }).then(() => {
                      setExitProtected(false);
                      setExitWarning('');
                      return execute({ action: 'begin' });
                    }),
          });
        }
      } catch (error) {
        setView({ kind: 'failed', message: (error as Error).message, retry: resumeAdoption });
      }
    }
    void resumeAdoption();
  }, []);

  async function close() {
    if (running.current || view.kind === 'progress') return;
    try {
      if (!preview) {
        await call('storage_adoption_dismiss', { jobId: job.current });
      }
      onClose();
    } catch (error) {
      setView({ kind: 'failed', message: (error as Error).message, retry: () => void close() });
    }
  }

  const [stepLabel, stepHint] = steps[progress.step];
  const progressLabel = progress.method ? `${stepLabel}（方式${progress.method}）` : stepLabel;
  const count = progress.count;
  const canClose = view.kind !== 'progress';
  const showFooterDivider = view.kind === 'complete' || view.kind === 'failed';
  function confirmSync(outcome: Confirm, localData?: LocalDataChoice) {
    void execute({
      action: 'confirmSync',
      vaultId: outcome.vaultId,
      changesRoot: outcome.changesRoot,
      localData,
    });
  }
  return (
    <Dialog
      closeButtonVariant="outline"
      open
      dismissable={canClose && !exitProtected}
      onOpenChange={(open) => {
        if (!open) void close();
      }}
      title={
        clonePreview
          ? '快速配置同步（预演）'
          : preview
            ? '验证存储源（预演）'
            : paired
              ? '快速配置同步'
              : '验证存储源'
      }
    >
      <div
        className="storage-verification"
        data-show-footer-divider={showFooterDivider || undefined}
      >
        {exitWarning && (
          <p className="error-text" role="alert">
            {exitWarning}
          </p>
        )}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            className="storage-verification-content"
            key={view.kind}
            initial={{ opacity: 0, filter: reduced ? 'none' : 'blur(4px)' }}
            animate={{ opacity: 1, filter: 'none' }}
            exit={{ opacity: 0, filter: reduced ? 'none' : 'blur(3px)' }}
            transition={{ duration: reduced ? 0 : 0.1, ease: [0.23, 1, 0.32, 1] }}
          >
            {(view.kind === 'progress' || view.kind === 'failed') && (
              <div
                className="storage-verification-status"
                data-failed={view.kind === 'failed' || undefined}
              >
                <p className="storage-verification-message">
                  {view.kind === 'failed'
                    ? '验证未完成'
                    : progress.method
                      ? '正在同步，请稍候'
                      : '正在验证配置，请稍候'}
                </p>
                <div className="storage-verification-step" role="status">
                  <span>{progressLabel}</span>
                  {count && (
                    <span className="storage-verification-count">
                      <span className="sr-only">
                        {count[0]}/{count[1]} 个同步对象
                      </span>
                      <StorageDigits
                        value={String(count[0])}
                        frames={
                          reduced || progress.previousCount === undefined
                            ? [String(count[0])]
                            : [String(progress.previousCount), String(count[0])]
                        }
                      />
                      <span aria-hidden="true">/{count[1]}</span>
                    </span>
                  )}
                </div>
                <ProgressBar
                  aria-label={progressLabel}
                  isIndeterminate={!count && view.kind !== 'failed'}
                  value={
                    count && count[1] > 0
                      ? (count[0] / count[1]) * 100
                      : count || view.kind === 'failed'
                        ? 100
                        : undefined
                  }
                >
                  <ProgressBar.Track>
                    <ProgressBar.Fill />
                  </ProgressBar.Track>
                </ProgressBar>
                {progress.method === 'C' && (
                  <div className="storage-verification-step" role="note">
                    读取历史变更可能耗时较长。数据量较大时会发出大量请求，存储服务商可能按请求计费。
                  </div>
                )}
                {view.kind === 'failed' && (
                  <div role="alert" className="storage-verification-error">
                    <p>{view.message}</p>
                    <p>{preview ? '点击「重试」，然后填入演示值。' : stepHint}</p>
                  </div>
                )}
              </div>
            )}
            {view.kind === 'key' && (
              <>
                <h3>{useCloudPassphrase ? '使用保护口令' : '验证根秘钥'}</h3>
                <p>
                  {preview
                    ? '此场景模拟存储桶已有 Islune 数据。填入演示值可继续，输入其他值可查看失败提示。'
                    : useCloudPassphrase
                      ? '输入备份时设置的保护口令，从当前存储源获取根秘钥。'
                      : '此存储源已有 Islune 数据。请在原设备打开「隐私与数据安全 → 秘钥管理 → 查看秘钥」，将完整的根秘钥粘贴到这里。'}
                </p>
                {!useCloudPassphrase && (
                  <Field label="根秘钥">
                    <RootKeyText value={recoveryKey} onChange={setRecoveryKey} />
                  </Field>
                )}
                {(useCloudPassphrase || protectedKey) && (
                  <Field label="保护口令">
                    <Input
                      type="password"
                      autoComplete="off"
                      value={passphrase}
                      onChange={(event) => setPassphrase(event.target.value)}
                    />
                  </Field>
                )}
                <Button
                  variant="outline"
                  onClick={() => {
                    setPassphrase('');
                    setRecoveryKey('');
                    setUseCloudPassphrase((current) => !current);
                  }}
                >
                  {useCloudPassphrase ? '改用根秘钥' : '使用保护口令'}
                </Button>
              </>
            )}
            {view.kind === 'confirm' && (
              <>
                <h3>
                  {view.outcome.hasLocalData
                    ? '如何处理本地数据？'
                    : '根秘钥已验证。现在同步数据？'}
                </h3>
                <p>
                  {view.outcome.hasLocalData
                    ? '合并会保留本地独有的记录和主页布局。与云端冲突的内容会留待你选择。舍弃后将使用云端数据。'
                    : '可以立即接收存储桶中的 Islune 数据。'}
                </p>
                {view.outcome.changesRoot && (
                  <p>
                    {preview
                      ? '预演会模拟更换根秘钥、重启和首次同步。'
                      : 'Islune 将重启以更换数据库的根秘钥。旧数据库会保留 7 天，可在「数据管理」查看。'}
                  </p>
                )}
              </>
            )}
            {view.kind === 'complete' && (
              <>
                <h3>
                  {view.passphraseSaved
                    ? '保护口令已设置'
                    : view.alreadyVerified
                      ? '存储源已验证'
                      : view.synchronized
                        ? '首次同步完成'
                        : '配置验证通过'}
                </h3>
                <p>
                  {preview ? (
                    '预演已完成，演示数据仅用于显示进度。'
                  ) : (
                    <>
                      {view.passphraseSaved
                        ? cloudKeyBackupEnabled
                          ? '根秘钥已加密备份至当前存储源，可在其他设备使用保护口令获取。'
                          : '已在本机设置保护口令。云端秘钥备份已关闭。'
                        : view.alreadyVerified
                          ? '可以继续使用此存储源。'
                          : view.synchronized
                            ? '已同步可自动处理的数据，并开启自动同步。'
                            : '存储源已启用，Islune 会自动同步到存储桶。'}
                    </>
                  )}
                </p>
                {!clonePreview && !!view.conflicts && (
                  <p>
                    还有 {view.conflicts} 条记录需要你选择版本，可在「同步与备份 →
                    需要你决定的冲突」处理。
                  </p>
                )}
              </>
            )}
            {view.kind === 'passphrase' && (
              <>
                <h3>设置保护口令</h3>
                <p>
                  {preview
                    ? '输入演示用的保护口令，查看保存结果。'
                    : cloudKeyBackupEnabled
                      ? '根秘钥会用保护口令加密后备份至当前存储源。已有云端备份时，请填写原保护口令。'
                      : '云端秘钥备份已关闭，保护口令仅用于加密本机的根秘钥副本。'}
                </p>
                <ProtectionPassphraseFields
                  value={passphrase}
                  confirmation={confirmation}
                  onChange={setPassphrase}
                  onConfirm={setConfirmation}
                />
              </>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
      <DialogFooter>
        {view.kind === 'failed' && <Button onClick={view.retry}>重试</Button>}
        {preview && view.kind === 'key' && (
          <Button
            variant="outline"
            onClick={() => {
              if (useCloudPassphrase) setPassphrase(previewPassphrase);
              else setRecoveryKey(previewKey);
            }}
          >
            填入演示值
          </Button>
        )}
        {view.kind === 'key' && (
          <Button
            variant="outline"
            outlineTone="accent"
            disabled={
              !(useCloudPassphrase ? passphrase : recoveryKey).trim() ||
              (protectedKey && !passphrase)
            }
            onClick={() =>
              void execute({
                action: 'recoveryKey',
                vaultId: view.vaultId,
                recoveryKey: useCloudPassphrase ? '' : recoveryKey.trim(),
                passphrase: useCloudPassphrase || protectedKey ? passphrase : null,
                useCloudPassphrase,
              })
            }
          >
            {useCloudPassphrase ? '验证保护口令' : '验证根秘钥'}
          </Button>
        )}
        {view.kind === 'confirm' &&
          (view.outcome.hasLocalData ? (
            <>
              <Button
                variant="outline"
                outlineTone="danger"
                onClick={() => confirmSync(view.outcome, 'discard')}
              >
                舍弃本地数据
              </Button>
              <Button
                variant="outline"
                outlineTone="accent"
                onClick={() => confirmSync(view.outcome, 'merge')}
              >
                合并并同步
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              outlineTone="accent"
              onClick={() => confirmSync(view.outcome)}
            >
              立即同步
            </Button>
          ))}
        {view.kind === 'complete' &&
          !clonePreview &&
          !view.passphraseSaved &&
          !view.alreadyVerified &&
          (preview || !passphraseSet) && (
            <Button
              variant="outline"
              onClick={() =>
                setView({
                  kind: 'passphrase',
                  synchronized: view.synchronized,
                  conflicts: view.conflicts,
                })
              }
            >
              设置保护口令
            </Button>
          )}
        {view.kind === 'passphrase' && (
          <Button
            variant="outline"
            outlineTone="accent"
            disabled={!canSavePassphrase(passphrase, confirmation)}
            onClick={() => void execute({ action: 'setPassphrase', passphrase })}
          >
            保存保护口令
          </Button>
        )}
        {canClose && (
          <Button
            variant="outline"
            outlineTone={view.kind === 'complete' ? 'accent' : undefined}
            onClick={() => void close()}
          >
            {view.kind === 'confirm'
              ? '暂不同步'
              : view.kind === 'complete'
                ? '完成'
                : exitProtected
                  ? '结束验证'
                  : '关闭'}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
