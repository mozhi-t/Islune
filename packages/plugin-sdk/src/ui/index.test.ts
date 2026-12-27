import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as hostUI from '@islune/ui';
import * as pluginUI from './index';

describe('plugin component library', () => {
  it('exposes every host export, preserving the actual implementations', () => {
    expect(pluginUI.Tooltip.Content).toBeDefined();
    expect(pluginUI.Tooltip).toBe(hostUI.Tooltip);
    for (const [name, component] of Object.entries(hostUI)) {
      expect(pluginUI[name as keyof typeof pluginUI], name).toBe(component);
    }
  });

  it('composes host components with arbitrary plugin markup', () => {
    const markup = renderToStaticMarkup(
      createElement(pluginUI.PluginUIProvider, {
        children: createElement(pluginUI.Surface, {
          children: [
            createElement(pluginUI.Button, { key: 'button', variant: 'primary', children: '保存' }),
            createElement('textarea', { key: 'custom', 'aria-label': '自定义编辑器' }),
            createElement(pluginUI.Switch, { key: 'switch', 'aria-label': '提醒' }),
            createElement(pluginUI.IconButton, {
              key: 'circle',
              'aria-label': '圆形按钮',
              children: createElement('svg', { 'aria-hidden': true }),
            }),
            createElement(pluginUI.Slider, {
              key: 'slider',
              min: -10,
              max: 10,
              value: 0,
              readOnly: true,
            }),
          ],
        }),
      }),
    );
    expect(markup).toContain('button--primary');
    expect(markup).toContain('自定义编辑器');
    expect(markup).toContain('data-slot="switch"');
    expect(markup).toContain('data-slot="slider"');
    expect(markup).toContain('icon-button');
  });
});
