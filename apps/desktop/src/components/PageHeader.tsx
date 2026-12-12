import type { ReactNode } from 'react';
import { PageHeader as SharedPageHeader, type PageHeaderProps } from '@islune/ui';
import { PageActions, type ActionMenu } from './PageActions';

export function PageHeader({
  title,
  actions,
  meta,
  actionMenu,
}: PageHeaderProps & {
  actions?: ReactNode;
  actionMenu?: ActionMenu;
}) {
  return (
    <>
      <SharedPageHeader title={title} meta={meta} />
      <PageActions label={`${title}操作`} menu={actionMenu}>
        {actions}
      </PageActions>
    </>
  );
}
