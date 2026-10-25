import { createElement, type ComponentPropsWithoutRef, type HTMLAttributes } from 'react';
import { Slot } from '@radix-ui/react-slot';
import type { UiClassName } from './style-catalog';

export function UiElement({
  as = 'div',
  recipe: styles,
  className = '',
  ...props
}: HTMLAttributes<HTMLElement> & {
  as?: keyof HTMLElementTagNameMap;
  recipe: UiClassName | readonly UiClassName[];
}) {
  return createElement(as, {
    ...props,
    className: `${typeof styles === 'string' ? styles : styles.join(' ')} ${className}`,
  });
}

function recipe<
  Tag extends 'div' | 'main' | 'section' | 'article' | 'aside' | 'nav' | 'table' | 'button',
>(tag: Tag, name: string) {
  return function Recipe({
    className = '',
    asChild = false,
    ...props
  }: ComponentPropsWithoutRef<Tag> & { asChild?: boolean }) {
    return createElement(asChild ? Slot : tag, {
      ...props,
      className: `${name} ${className}`,
      ...(tag === 'button' && !asChild
        ? { type: (props as ComponentPropsWithoutRef<'button'>).type ?? 'button' }
        : {}),
    });
  };
}

// These use the actual host selectors, whose styles live in recipes/.
export const AppLayout = recipe('div', 'app');
export const Sidebar = recipe('aside', 'sidebar');
export const Main = recipe('div', 'main');
export const Content = recipe('main', 'content');
export const Surface = recipe('section', 'surface');
export const SectionTitle = recipe('div', 'section-title');
export const Toolbar = recipe('div', 'page-actions');
export const SplitView = recipe('div', 'split-view');
export const ListPane = recipe('aside', 'list-pane');
export const ListToolbar = recipe('div', 'list-toolbar');
export const EditorPane = recipe('div', 'editor-pane');
export const EditorToolbar = recipe('div', 'editor-toolbar');
export const RecordCard = recipe('button', 'record-card');
export const CardsGrid = recipe('div', 'cards-grid');
export const StatsGrid = recipe('div', 'stats-grid');
export const StatCard = recipe('div', 'stat-card');
export const FilterTabs = recipe('div', 'filter-tabs');
export const SegmentedControl = recipe('div', 'segmented');
export const PluginTabs = recipe('div', 'plugin-tabs');
export const SettingsLayout = recipe('div', 'settings-layout');
export const SettingsNav = recipe('nav', 'settings-nav');
export const SettingsPanel = recipe('section', 'settings-panel');
export const FormGrid = recipe('div', 'form-grid');
export const FormActions = recipe('div', 'form-actions');
export const SearchInput = recipe('div', 'search-input');
export const DataTable = recipe('table', 'data-table');
export const CommandResults = recipe('div', 'command-results');
export const CommandResult = recipe('button', 'command-result');
export const NotificationList = recipe('div', 'notification-list');
export const Widget = recipe('section', 'widget');
export const WidgetHeading = recipe('div', 'widget-heading');
export const WidgetBody = recipe('div', 'widget-body');
export const WidgetListRow = recipe('div', 'widget-list-row');
export const WidgetEmpty = recipe('div', 'widget-empty');
export const CalendarGrid = recipe('div', 'calendar-grid');
export const CalendarPage = recipe('div', 'calendar-page');
export const CalendarDay = recipe('div', 'calendar-day');
export const TaskRow = recipe('div', 'task-row');
export const IdeaCard = recipe('article', 'idea-card');
export const BoardCard = recipe('button', 'board-card');
export const WhiteboardCard = recipe('article', 'whiteboard-card');
export const PluginCard = recipe('article', 'plugin-card');
export const ResourceRow = recipe('div', 'resource-row');
export const ResourceSection = recipe('section', 'note-resources');
export const ToastViewport = recipe('div', 'toasts');

export function Toast({
  kind = 'success',
  className = '',
  ...props
}: HTMLAttributes<HTMLDivElement> & { kind?: string }) {
  return <div {...props} className={`toast ${kind} ${className}`} />;
}
