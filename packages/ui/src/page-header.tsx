import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  /** @deprecated Page headers no longer display subtitles. */
  description?: string;
  meta?: ReactNode;
}

/** The visual heading; callers own page actions and navigation. */
export function PageHeader({ title, meta }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
      </div>
      {meta && <div className="page-header-meta">{meta}</div>}
    </header>
  );
}
