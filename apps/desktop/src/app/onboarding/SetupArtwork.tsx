import {
  ArrowLeftRight,
  Check,
  Cloud,
  Database,
  Folder,
  ListChecks,
  Moon,
  NotebookPen,
  Puzzle,
  Sun,
  X,
} from 'lucide-react';
import { IsluneStar } from '@islune/ui';
import type { SetupStep } from './setup';
import '@islune/ui/recipes/onboarding-artwork.css';

function MiniWindow({ dark = false }: { dark?: boolean }) {
  return (
    <div className="setup-window" data-dark={dark}>
      <div>
        <i />
        <i />
        <i />
      </div>
      <aside>
        <i />
        <i />
        <i />
      </aside>
      <section>
        <i />
        <i />
        <i />
        <i />
      </section>
    </div>
  );
}

export function SetupArtwork({ step }: { step: Exclude<SetupStep, 'welcome'> }) {
  return (
    <div className="setup-art" aria-hidden="true">
      {step === 'language' && (
        <>
          <div className="setup-bubble setup-paper">A</div>
          <div className="setup-bubble setup-blue">文</div>
          <ArrowLeftRight className="setup-translate" size={32} />
        </>
      )}
      {step === 'appearance' && (
        <>
          <MiniWindow dark />
          <MiniWindow />
          <span className="setup-theme-icon setup-paper">
            <Sun />
          </span>
          <span className="setup-theme-icon setup-blue">
            <Moon />
          </span>
        </>
      )}
      {step === 'general' && (
        <>
          <MiniWindow />
          <span className="setup-close setup-paper">
            <X />
          </span>
          <div className="setup-tray setup-paper">
            <i />
            <i />
            <IsluneStar />
          </div>
        </>
      )}
      {step === 'storage' && (
        <>
          <div className="setup-wire">
            <i />
            <i />
          </div>
          <span className="setup-node setup-paper">
            <Database />
          </span>
          <span className="setup-node setup-blue">
            <Cloud />
          </span>
        </>
      )}
      {step === 'plugins' && (
        <div className="setup-tools">
          {[NotebookPen, ListChecks, Folder, Puzzle].map((Icon, i) => (
            <span key={i} className={i === 3 ? 'setup-blue' : 'setup-paper'}>
              <Icon />
            </span>
          ))}
        </div>
      )}
      {step === 'complete' && (
        <>
          <div className="setup-orbit" />
          <div className="setup-orbit" />
          <div className="setup-brand setup-paper">
            <IsluneStar />
          </div>
          <span className="setup-check setup-blue">
            <Check />
          </span>
        </>
      )}
    </div>
  );
}
