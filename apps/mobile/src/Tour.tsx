import { Button, Dialog, DialogFooter } from '@islune/ui';
import { Bell, Check, Home, LayoutGrid, Plus, Search, Settings, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { SystemWidget } from '../../desktop/src/pages/dashboard/SystemWidget';

const lessons = [
  [
    '布置你的主页',
    '长按组件或点右上角的编辑按钮。拖动卡片可移动，拖动右下角可缩放。试着添加一张日期牌。',
  ],
  [
    '打开或切换应用',
    '点底栏的「应用」打开插件，再点一次切换插件。在底栏左右滑动可以切换主页、应用和设置。',
  ],
  [
    '搜索和查看提醒',
    '点主页的放大镜或从底栏上滑打开搜索。点铃铛查看提醒。在「设置 → 快捷手势」可以更改滑动操作。',
  ],
  [
    '在其他设备上使用',
    '在设置中打开「同步与备份」，从原设备快速配置同步。手机和桌面会各自保留主页布局。',
  ],
];
export function Tour({ close }: { close: () => void }) {
  const [step, setStep] = useState(0);
  const [placed, setPlaced] = useState(false);
  const [opened, setOpened] = useState(false);
  const [menu, setMenu] = useState(false);
  const [choice, setChoice] = useState('');
  const [tool, setTool] = useState('');
  const last = step === lessons.length - 1;
  return (
    <Dialog
      open
      title="新手教程"
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <div className="mobile-lesson">
        <div className="mobile-lesson-demo">
          {step === 0 &&
            (placed ? (
              <div className="tile-content" data-id="date">
                <SystemWidget id="date" />
              </div>
            ) : (
              <Button variant="outline" onClick={() => setPlaced(true)}>
                <Plus size={20} />
                添加日期牌
              </Button>
            ))}
          {step === 1 && (
            <>
              <strong>{choice || (opened ? '再次轻点「应用」切换' : '点「应用」试试看')}</strong>
              {menu && (
                <div className="mobile-inline-actions">
                  {['笔记', '任务清单'].map((label) => (
                    <Button
                      key={label}
                      onClick={() => {
                        setChoice(label);
                        setMenu(false);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              )}
              <div className="mobile-inline-actions">
                <Home size={20} />
                <Button
                  variant={opened ? 'primary' : 'outline'}
                  onClick={() => {
                    if (opened) setMenu(!menu);
                    setOpened(true);
                  }}
                >
                  <LayoutGrid size={18} />
                  应用
                </Button>
                <Settings size={20} />
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <div className="mobile-inline-actions">
                <Button onClick={() => setTool('搜索标题、正文或标签')}>
                  <Search size={17} />
                  搜索
                </Button>
                <Button onClick={() => setTool('周五 09:00 · 提交本周计划')}>
                  <Bell size={17} />
                  通知
                </Button>
              </div>
              <span aria-live="polite">{tool || '轻点按钮查看示例'}</span>
            </>
          )}
          {step === 3 && (
            <>
              <Smartphone size={38} />
              <span>设置 › 同步与备份</span>
            </>
          )}
        </div>
        <small>
          练习 {step + 1} / {lessons.length} · 不会改动真实数据
        </small>
        <h2>{lessons[step][0]}</h2>
        <p>{lessons[step][1]}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          跳过
        </Button>
        {step > 0 && (
          <Button variant="outline" onClick={() => setStep(step - 1)}>
            上一步
          </Button>
        )}
        <Button variant="primary" onClick={() => (last ? close() : setStep(step + 1))}>
          {last ? (
            <>
              <Check size={17} />
              完成
            </>
          ) : (
            '下一步'
          )}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
