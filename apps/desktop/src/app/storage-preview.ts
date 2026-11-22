import { isDatabaseConversion, type StorageOperation } from './StorageExitWarning';

export interface MaintenanceStatus {
  kind: StorageOperation;
  step: string;
  percent: number | null;
  databaseStep?: number;
  phase: 'working' | 'done' | 'retry' | 'failed';
  error: string | null;
  seconds: number | null;
  reduceMotion: boolean;
}

export interface StoragePreview {
  kind: StorageOperation;
  frame: ArrayBuffer;
  reduceMotion: boolean;
  onClose: (completed: boolean) => void;
}

type TimedStep = readonly [start: number, label: string, percent: number | null];

export function databaseSteps(kind?: StorageOperation) {
  return [
    '正在准备数据库',
    kind === 'encryptDatabase' ? '正在加密数据库' : '正在解密数据库',
    '正在校验数据库',
    '正在应用更改',
  ] as const;
}

export function databaseStepIndex(status: MaintenanceStatus) {
  const steps = databaseSteps(status.kind);
  return Math.min(
    steps.length - 1,
    Math.max(0, status.databaseStep ?? steps.findIndex((step) => step === status.step)),
  );
}

export function databaseTotalProgress(status: MaintenanceStatus) {
  if (status.phase === 'done') return 100;
  return Math.min(
    99,
    Math.floor(
      (databaseStepIndex(status) * 100 + (status.percent ?? 0)) / databaseSteps(status.kind).length,
    ),
  );
}

const databasePreviewStepDuration = 3_000;

function databaseTimeline(kind: StorageOperation): TimedStep[] {
  const labels = databaseSteps(kind);
  return [
    ...labels.map((label, index): TimedStep => [index * databasePreviewStepDuration, label, 0]),
    [labels.length * databasePreviewStepDuration, '已完成', 100],
  ];
}

const steps: Record<StorageOperation, readonly TimedStep[]> = {
  encryptDatabase: databaseTimeline('encryptDatabase'),
  decryptDatabase: databaseTimeline('decryptDatabase'),
  move: [
    [0, '数据准备中', null],
    [600, '正在复制数据文件', 18],
    [1450, '正在复制数据文件', 47],
    [2250, '正在校验数据文件', 64],
    [3050, '正在校验加密数据库', 77],
    [3850, '正在清理旧数据', 92],
    [4650, '已完成', 100],
  ],
  reset: [
    [0, '数据准备中', null],
    [600, '正在创建空白加密数据库', 12],
    [1450, '正在校验加密数据库', 77],
    [2250, '正在清理旧数据', 92],
    [3050, '已完成', 100],
  ],
};

export function createStoragePreview({ kind, reduceMotion }: StoragePreview) {
  let started: number | undefined;
  let restartAt: number | undefined;
  return {
    start: () => {
      started = performance.now();
    },
    status(completionVisible = false): MaintenanceStatus {
      const now = performance.now();
      const elapsed = now - (started ?? now);
      const timeline = steps[kind];
      const next = timeline.findIndex(([at]) => at > elapsed);
      const index = next === -1 ? timeline.length - 1 : next - 1;
      const [stepStartedAt, step, milestone] = timeline[index];
      const database = isDatabaseConversion(kind);
      const done = milestone === 100;
      const percent =
        database && !done
          ? Math.min(
              99,
              Math.floor(((elapsed - stepStartedAt) / databasePreviewStepDuration) * 100),
            )
          : milestone;
      if (completionVisible && done) restartAt ??= now + 15_000;
      return {
        kind,
        step,
        percent,
        databaseStep: database ? Math.min(index, timeline.length - 2) : undefined,
        phase: done ? 'done' : 'working',
        error: null,
        seconds: restartAt === undefined ? null : Math.max(0, Math.ceil((restartAt - now) / 1_000)),
        reduceMotion,
      };
    },
  };
}
