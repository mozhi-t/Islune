import type { CSSProperties } from 'react';

export function noteTypography(options: Record<string, string | number | boolean>): CSSProperties {
  const style: Record<string, string> = {};
  if (options['typography.widthMode'] === 'fixed')
    style['--note-content-width'] = `${options['typography.width']}px`;
  for (const name of [
    'title',
    'body',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'list',
    'quote',
    'table',
    'inlineCode',
    'codeBlock',
  ]) {
    style[`--note-font-${name}`] = `${options[`typography.${name}`]}px`;
  }
  style['--note-line-height'] = String(options['typography.lineHeight']);
  style['--note-paragraph-gap'] = `${options['typography.paragraphGap']}em`;
  return style as CSSProperties;
}
