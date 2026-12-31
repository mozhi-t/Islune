import { useCallback, useState } from 'react';
import { Modal } from '@islune/ui';
import { useAppStore } from '../../stores/app';
import { StartupPreview } from '../StartupGate';
import SetupWizard from './SetupWizard';
import '@islune/ui/recipes/product-tour.css';

export default function SetupPreview({ onClose }: { onClose: () => void }) {
  const [launching, setLaunching] = useState(false);
  const startTour = useCallback(() => {
    onClose();
    useAppStore.setState({ tour: 'preview' });
  }, [onClose]);
  if (launching) return <StartupPreview onClose={startTour} onCancel={onClose} />;
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      className="setup-preview"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Container>
        <Modal.Dialog aria-label="初始化引导预演">
          <SetupWizard mode="preview" onEnter={() => setLaunching(true)} onExit={onClose} />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
