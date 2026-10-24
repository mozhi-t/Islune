import type { ReactNode } from 'react';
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
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        {meta && <div className="page-header-meta">{meta}</div>}
      </header>
      <PageActions label={`${title}操作`} menu={actionMenu}>
        {actions}
      </PageActions>
    </>
  );
}
