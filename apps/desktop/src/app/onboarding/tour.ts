import { practicing, type TourPage } from './tourSession';

export interface TourStep {
  page: TourPage;
  title: string;
  text: string;
  target: string | null;
  returnHome?: boolean;
  action?: 'click' | 'context' | 'remove' | 'explore';
}

const homeButton = '[data-nav-key="/"]';
const editButton = '.page-action-island .floating-action-toggle';
const practiceWidget = '[data-tour="practice-widget"]';
const categories = {
  plugins: '点击左侧的「插件管理」，看看在哪里获取和启用插件。',
  sync: '点击左侧的「同步与备份」，了解怎样把当前配置带到另一台设备。',
  privacy: '点击左侧的「隐私与数据安全」，找到保管根秘钥的入口。',
  shortcuts: '点击左侧的「快捷键」，看看如何更换搜索的按键组合。',
};

export function tourSteps(home: boolean, search: string, capture: string): TourStep[] {
  const steps: TourStep[] = [];
  if (home)
    steps.push(
      {
        page: 'home',
        title: '从主页开始',
        target: homeButton,
        text: '时钟、日历和待办都可以放在这里。接下来试着添加、修改和移除一个小组件。练习不会改变你的主页布局。',
      },
      {
        page: 'edit',
        title: '试着编辑主页',
        target: editButton,
        action: 'click',
        text: '点击右下角的铅笔，展开主页编辑工具。接下来试着把一个小组件放到主页上。',
      },
      {
        page: 'tools',
        title: '认识编辑工具',
        target: '.page-action-island[data-expanded="true"] .floating-action-circle',
        text: '从上到下依次是撤销、重做、重置和添加组件。编辑时，拖动组件可以换位置，拖动四角可以调整大小。',
      },
      {
        page: 'add',
        title: '添加一个小组件',
        target: '[data-tour="add-widget"]',
        action: 'click',
        text: '点击加号打开组件库，选一张喜欢的卡片。这里既有系统组件，也有已启用的插件提供的组件。',
      },
      {
        page: 'replace',
        title: '试试右键菜单',
        target: practiceWidget,
        action: 'context',
        text: '可以先拖动它或拉动四角。右键点击刚添加的组件，或按 Shift + F10 打开菜单。',
      },
      {
        page: 'remove',
        title: '移除这个小组件',
        target: practiceWidget,
        action: 'remove',
        text: '按住组件中间向下拖，底部会出现垃圾桶。看到「松手删除」后松开鼠标。也可以右键选择「删除小组件」。',
      },
      {
        page: 'close',
        title: '收起编辑工具',
        target: editButton,
        action: 'click',
        text: '点击右下角的叉号结束练习。平时这样收起工具，Islune 就会保存你的布局。移除小组件不会卸载插件。',
      },
      {
        page: 'sidebar',
        title: '在侧栏切换工具',
        target: '.sidebar > nav',
        text: '带有独立页面的插件会出现在这里。想调整顺序或隐藏不常用的入口，可以打开「设置 → 首页与导航」。',
      },
    );
  steps.push(
    {
      page: 'search',
      title: '搜索记录和命令',
      target: '[data-tour="search"]',
      action: 'click',
      text:
        '点击放大镜，试着输入关键词，再关闭搜索窗口。平时按 ' +
        search +
        ' 可以搜索，按 ' +
        capture +
        ' 可以快速记录。',
    },
    {
      page: 'notifications',
      title: '查看通知',
      target: '[data-tour="notifications"]',
      action: 'click',
      text: '铃铛上的圆点代表有未读消息。点击铃铛，试试在通知中心筛选提醒。',
    },
    {
      page: 'settings',
      title: '快速找到设置项',
      target: '.settings-search-bar, .settings-search-popover',
      action: 'explore',
      text: '试着输入“托盘”或“备份”，再从搜索结果中选一项，看看它在哪里。',
    },
    {
      page: 'plugins',
      title: '添加更多工具',
      target: '#setting-plugin-market',
      action: 'explore',
      text: '点击「浏览」，试试在插件市场里找插件。安装并启用后，就可以在主页添加它提供的小组件。关闭市场窗口后再继续。',
    },
    {
      page: 'sync',
      title: '连接其他设备',
      target: '#setting-sync-clone',
      text: '添加并验证存储源后，在原设备点击「开始克隆」，选择「我是源设备」。在新设备打开「我是新设备」即可接收配置。',
    },
    {
      page: 'privacy',
      title: '保管好根秘钥',
      target: '#setting-export-recovery-key',
      text: '根秘钥用于解密数据库和备份。请另存一份放在安全的地方，切勿发给他人。练习时无需打开秘钥。',
    },
    {
      page: 'shortcuts',
      title: '用熟悉的快捷键',
      target: '#setting-shortcut-search',
      text: '以后想换快捷键，点击当前组合键，再按下习惯的按键即可。旁边的重置按钮可以恢复默认值。',
    },
    {
      page: 'done',
      title: '现在可以开始了',
      target: null,
      returnHome: home,
      text: home
        ? '练习结束了，你的主页布局已保留。以后想调整小组件，点击右下角的铅笔就行。'
        : '你已经了解了搜索、通知和常用设置。点击「完成」，开始使用 Islune 吧。',
    },
  );
  return steps;
}

// Navigation is a prerequisite, never a side effect of advancing the tour.
// This applies in both directions, including when preview starts inside Settings.
export function tourPrompt(
  step: TourStep,
  pathname: string,
  search: string,
  menu?: 'replace' | 'text' | 'remove',
  searchResult?: string,
): TourStep {
  const { page } = step;
  if (page === 'home' || page === 'edit' || practicing(page) || step.returnHome) {
    if (pathname !== '/')
      return {
        page,
        title: page === 'home' ? '从主页开始' : '回到主页',
        target: homeButton,
        action: 'click',
        text:
          page === 'done'
            ? '点击左上角的小房子，回到刚才练习的主页。'
            : '点击左上角的小房子，进入主页。接下来的练习不会改动已保存的布局。',
      };
    if (menu === 'text')
      return {
        page,
        title: '换成自己的文字',
        target: '[data-tour="edit-text"]',
        action: 'click',
        text: '点击「修改文本」，写一句想放在主页上的话，也可以试试字号和对齐方式。点击「应用」查看效果。',
      };
    if (menu && (page === 'replace' || page === 'remove'))
      return page === 'replace'
        ? {
            page,
            title: '换一个小组件',
            target: '[data-tour="replace-widget"]',
            action: 'click',
            text: '点击「替换小组件」，再选一张不同的卡片。这样就能在原来的位置换成更常用的组件。',
          }
        : {
            page,
            title: '从菜单删除',
            target: '[data-tour="remove-widget"]',
            action: 'click',
            text: '点击「删除小组件」移除这张卡片。想改用拖动，可以按 Esc 关掉菜单再试。',
          };
  }
  if (page !== 'settings' && !(page in categories)) return step;
  if (pathname !== '/settings')
    return {
      page,
      title: '打开设置',
      target: '.sidebar-bottom a[href="/settings"]',
      action: 'click',
      text: '点击左下角的齿轮。外观、关闭窗口时的行为和同步方式都可以在这里重新调整。',
    };
  const params = new URLSearchParams(search);
  if (page === 'settings' && params.has('q'))
    return {
      page,
      title: '查看搜索结果',
      target: '.settings-menu-content:has(.settings-results-header)',
      action: 'explore',
      text: '点击任意一条结果就能找到对应的设置。也可以在上方换个关键词。',
    };
  if (page === 'settings' && searchResult)
    return {
      page,
      title: '找到了',
      target: searchResult,
      text: '这就是你刚刚选中的设置项。现在可以先看看，结束教程后再按需调整。',
    };
  if (page in categories && (params.get('section') !== page || params.has('q'))) {
    return {
      page,
      title: step.title,
      target: '[data-tour-section="' + page + '"]',
      action: 'click',
      text: categories[page as keyof typeof categories],
    };
  }
  return step;
}

type Size = { width: number; height: number };
export type Rect = Size & { left: number; top: number };

// When the coach changes from beside a target to above or below it, open
// vertical space first. Retracing that path needs the opposite order.
export function tourTravel(from: Rect, start: Rect, to: Rect, end: Pick<Rect, 'left' | 'top'>) {
  function side(frame: Rect, left: number) {
    if (frame.left + frame.width <= left) return 'right';
    if (left + start.width <= frame.left) return 'left';
    return 'vertical';
  }
  const before = side(from, start.left);
  const after = side(to, end.left);
  if (before === after) return 'direct';
  if (after === 'vertical') return 'vertical-first';
  if (before === 'vertical') return 'horizontal-first';
  return Math.abs(end.top - start.top) > start.height ? 'cross' : 'direct';
}

export function tourLayout(target: Rect, card: Size, viewport: Size, preferVertical = false) {
  const inset = 14;
  const gap = 18;
  const clamp = (value: number, max: number) => Math.max(inset, Math.min(value, max - inset));
  const left = Math.max(4, target.left - 5);
  const top = Math.max(4, target.top - 5);
  const right = Math.min(viewport.width - 4, target.left + target.width + 5);
  const bottom = Math.min(viewport.height - 4, target.top + target.height + 5);
  const frame = { left, top, width: right - left, height: bottom - top };
  const { height } = viewport;
  const y = clamp((top + bottom - card.height) / 2, height - card.height);
  const fits = (space: number, size: number) => space >= size + gap + inset;
  // A list can fill the entire right pane. Use the space over the sidebar
  // instead of covering the results or the controls the user needs to click.
  const side = Math.max(left, viewport.width - right) - gap - inset;
  const maxWidth =
    side >= 204 && !fits(height - bottom, card.height) && !fits(top, card.height)
      ? side
      : viewport.width - 2 * inset;
  const width = Math.min(card.width, maxWidth);
  const x = clamp((left + right - width) / 2, viewport.width - width);
  const above = { left: x, top: clamp(top - card.height - gap, height - card.height) };
  const below = { left: x, top: bottom + gap };
  // A practice widget and its menu often sit across from the editing tools.
  // Leave that horizontal path clear for the frame to travel in both directions.
  if (preferVertical) {
    if (fits(top, card.height)) return { frame, panel: above, maxWidth };
    if (fits(height - bottom, card.height)) return { frame, panel: below, maxWidth };
  }
  const panel = fits(viewport.width - right, width)
    ? { left: right + gap, top: y }
    : fits(left, width)
      ? { left: left - width - gap, top: y }
      : fits(height - bottom, card.height)
        ? below
        : above;
  return { frame, panel, maxWidth };
}
