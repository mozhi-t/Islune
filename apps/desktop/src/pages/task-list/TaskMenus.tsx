import { Button, Dropdown, Label, Separator } from '@islune/ui';
import { Ellipsis } from 'lucide-react';
import { text, number, type Row } from '../../services/core';
import { dateOf, priorities, shiftDay } from './task-model';

export function TaskMenu({
  row,
  categories,
  today,
  patch,
  edit,
  remove,
}: {
  row: Row;
  categories: Row[];
  today: string;
  patch: (values: Record<string, unknown>) => void;
  edit: (focusTags?: boolean) => void;
  remove: () => void;
}) {
  return (
    <Dropdown>
      <Button
        variant="ghost"
        className="task-list-row-more"
        aria-label={`${text(row, 'title')}更多操作`}
      >
        <Ellipsis size={18} />
      </Button>
      <Dropdown.Popover>
        <Dropdown.Menu aria-label="任务操作">
          <Dropdown.SubmenuTrigger>
            <Dropdown.Item id="delay" textValue="延期">
              <Label>延期</Label>
              <Dropdown.SubmenuIndicator />
            </Dropdown.Item>
            <Dropdown.Popover>
              <Dropdown.Menu aria-label="延期">
                <Dropdown.Item
                  id="tomorrow"
                  onAction={() => patch({ due_date: shiftDay(today, 1) })}
                >
                  明天
                </Dropdown.Item>
                <Dropdown.Item
                  id="seven-days"
                  onAction={() => patch({ due_date: shiftDay(dateOf(row) || today, 7) })}
                >
                  延后7天
                </Dropdown.Item>
                <Dropdown.Item id="pick-date" onAction={() => edit()}>
                  自选日期
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown.SubmenuTrigger>
          <Dropdown.SubmenuTrigger>
            <Dropdown.Item id="priority" textValue="更改优先级">
              <Label>更改优先级</Label>
              <Dropdown.SubmenuIndicator />
            </Dropdown.Item>
            <Dropdown.Popover>
              <Dropdown.Menu
                aria-label="优先级"
                selectionMode="single"
                selectedKeys={new Set([String(number(row, 'priority'))])}
                onAction={(key) => patch({ priority: Number(key) })}
              >
                {[1, 2, 3, 0].map((p) => (
                  <Dropdown.Item id={String(p)} key={p} textValue={priorities[p]}>
                    <span className={`task-priority-dot task-priority-${p}`} />
                    <Label>{priorities[p]}</Label>
                    <Dropdown.ItemIndicator />
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown.SubmenuTrigger>
          <Dropdown.Item id="pin" onAction={() => patch({ pinned: number(row, 'pinned') ? 0 : 1 })}>
            {number(row, 'pinned') ? '取消置顶' : '置顶'}
          </Dropdown.Item>
          <Dropdown.SubmenuTrigger>
            <Dropdown.Item id="category" textValue="更改分类">
              <Label>更改分类</Label>
              <Dropdown.SubmenuIndicator />
            </Dropdown.Item>
            <Dropdown.Popover>
              <Dropdown.Menu
                aria-label="任务分类"
                selectionMode="single"
                selectedKeys={new Set([text(row, 'project_id') || 'uncategorized'])}
                onAction={(key) =>
                  patch({ project_id: key === 'uncategorized' ? null : String(key) })
                }
              >
                <Dropdown.Item id="uncategorized">未分类</Dropdown.Item>
                {categories.map((c) => (
                  <Dropdown.Item key={c.id} id={c.id}>
                    {text(c, 'name')}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown.SubmenuTrigger>
          <Dropdown.Item id="tags" onAction={() => edit(true)}>
            更改标签
          </Dropdown.Item>
          <Dropdown.Item id="edit" onAction={() => edit()}>
            编辑详情
          </Dropdown.Item>
          <Separator />
          <Dropdown.Item id="delete" variant="danger" onAction={remove}>
            删除
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

export function CategoryMenu({
  row,
  edit,
  remove,
}: {
  row: Row;
  edit: () => void;
  remove: () => void;
}) {
  return (
    <Dropdown>
      <Button
        variant="ghost"
        className="task-category-more"
        aria-label={`${text(row, 'name')}分类操作`}
      >
        <Ellipsis size={15} />
      </Button>
      <Dropdown.Popover>
        <Dropdown.Menu aria-label="分类操作">
          <Dropdown.Item id="edit-category" onAction={edit}>
            编辑分类
          </Dropdown.Item>
          <Dropdown.Item id="delete-category" variant="danger" onAction={remove}>
            删除分类
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
