import { useState } from 'react';
import { GlassSegmentedControl, GlassSwitch, PluginUIProvider } from '@workspace/plugin-sdk/ui';
import { Plane } from '@workspace/plugin-sdk/ui/icons';

export function GlassNavigationFixture() {
  const [value, setValue] = useState('one');
  const comparison = new URLSearchParams(location.search).has('glass-comparison');
  return (
    <PluginUIProvider>
      <style>{`
      body { margin: 0; }
      .glass-reference-stage { display: grid; min-height: 100vh; place-content: center; background: #fff; }
      .glass-reference-scene { position: relative; width: 396px; height: 132px; display: grid; place-items: center; background: linear-gradient(124deg,#58e2db 0%,#9aeee1 32%,#60b8ed 32.5%,#3ca5ea 65%,#075abf 100%); }
      .glass-reference-scene::before { content: ''; position: absolute; left: 42px; top: 16px; width: 204px; height: 100px; background: rgb(255 255 255 / 16%); transform: skewX(38deg); }
      .glass-reference-scene .glass-segmented { width: 364px; height: 64px; }
      .glass-reference-scene .glass-segmented button,
      .glass-reference-scene .glass-segmented__labels > span { flex-direction: column; gap: 3px; font-size: 12px; font-weight: 500; }
      .glass-reference-value { margin: 16px 0 0; color: #202124; text-align: center; font: 13px system-ui; }
      .glass-reference-comparison { margin-top: 24px; }
    `}</style>
      <main className="glass-reference-stage">
        <div className="glass-reference-scene">
          <GlassSegmentedControl
            label="参考导航"
            value={value}
            onValueChange={setValue}
            options={[
              { value: 'one', label: 'Tab 1', icon: <Plane size={22} fill="currentColor" /> },
              { value: 'two', label: 'Tab 2', icon: <Plane size={22} fill="currentColor" /> },
              { value: 'three', label: 'Tab 3', icon: <Plane size={22} fill="currentColor" /> },
            ]}
          />
        </div>
        <output className="glass-reference-value">{value}</output>
        {comparison && (
          <div className="glass-reference-scene glass-reference-comparison">
            <GlassSwitch aria-label="设置开关对照" defaultChecked />
          </div>
        )}
      </main>
    </PluginUIProvider>
  );
}
