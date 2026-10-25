import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: string;
  meta?: ReactNode;
}

/** The visual heading; callers own page actions and navigation. */
export function PageHeader({ title, description, meta }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {meta && <div className="page-header-meta">{meta}</div>}
    </header>
  );
}
