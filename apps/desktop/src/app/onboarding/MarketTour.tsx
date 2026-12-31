import { Spotlight } from './Spotlight';
import type { TourStep } from './tour';

export function MarketTour({
  index,
  onChange,
  local,
  allowed,
}: {
  index: number;
  onChange: (step: number | null) => void;
  local: boolean;
  allowed: boolean;
}) {
  const steps: TourStep[] = [
    {
      page: 'plugins',
      target: '.plugin-marketplace [role="tablist"]',
      title: '选择插件来源',
      text: '在「目录插件」里查找官方插件。如果手头已有安装包，点击「本地插件包」，看看从哪里导入。',
      action: 'explore',
    },
    local
      ? {
          page: 'plugins',
          target: allowed
            ? '.plugin-market-toolbar [aria-label="导入插件"]'
            : '.plugin-marketplace [role="tab"][aria-selected="true"]',
          title: '导入本地插件包',
          text: allowed
            ? '使用「导入插件」可以选择 .islune-plugin 文件。安装前请检查来源和所需权限。练习不会安装插件。'
            : '这台设备已关闭本地安装。需要导入可信的插件包时，可以回到「插件管理」开启本地安装。',
        }
      : {
          page: 'plugins',
          target: '.plugin-market-toolbar button:first-child',
          title: '获取官方插件',
          text: '「获取官方目录」会列出可用的插件。选中「查看并安装」后，先查看插件权限，再决定是否安装。练习不会下载插件。',
        },
    {
      page: 'plugins',
      target: '.plugin-search-field',
      title: '快速找到插件',
      text: '输入插件名可以筛选当前列表。点击「完成」可自行浏览。关闭插件市场窗口，就能回到设置继续教程。',
      action: 'explore',
    },
  ];
  return (
    <Spotlight
      step={steps[index]}
      counter={`插件市场 · ${index + 1} / ${steps.length}`}
      first={index === 0}
      last={index === steps.length - 1}
      back={() => onChange(index - 1)}
      next={() => onChange(index + 1)}
      finish={() => onChange(null)}
    />
  );
}
