import { LayoutGrid, ListChecks, NotebookText, Wallet, Lightbulb, Shapes } from 'lucide-react';
const icons = new Map([
  ['official.notes', NotebookText],
  ['official.fragments', Lightbulb],
  ['official.whiteboard', Shapes],
  ['official.subscriptions', Wallet],
  ['official.task-list', ListChecks],
]);
export function widgetIcon(pluginId: string) {
  return icons.get(pluginId) ?? LayoutGrid;
}
