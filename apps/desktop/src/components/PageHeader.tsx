import type { ReactNode } from 'react';
import { PageHeader as SharedPageHeader } from '@islune/ui';
import { PageActions, type ActionMenu } from './PageActions';

export function PageHeader({
  title,
  description,
  actions,
  meta,
  actionMenu,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  meta?: ReactNode;
  actionMenu?: ActionMenu;
}) {
  return (
    <>
      <SharedPageHeader title={title} description={description} meta={meta} />
      <PageActions label={`${title}操作`} menu={actionMenu}>
        {actions}
      </PageActions>
    </>
  );
}
