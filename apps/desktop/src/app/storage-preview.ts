import type { StorageOperation } from './StorageExitWarning';

export interface MaintenanceStatus {
  kind: StorageOperation;
  step: string;
  percent: number | null;
  phase: 'working' | 'done' | 'retry' | 'failed';
  error: string | null;
  seconds: number | null;
  reduceMotion: boolean;
}

export interface StoragePreview {
  kind: StorageOperation;
  frame: ArrayBuffer;
  reduceMotion: boolean;
  onClose: () => void;
}

type TimedStep = readonly [start: number, label: string, percent: number | null];

const steps: Record<StorageOperation, readonly TimedStep[]> = {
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
      const [, step, percent] = timeline[next === -1 ? timeline.length - 1 : next - 1];
      if (completionVisible && percent === 100) restartAt ??= now + 15_000;
      return {
        kind,
        step,
        percent,
        phase: percent === 100 ? 'done' : 'working',
        error: null,
        seconds: restartAt === undefined ? null : Math.max(0, Math.ceil((restartAt - now) / 1_000)),
        reduceMotion,
      };
    },
  };
}
