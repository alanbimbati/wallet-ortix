import { useEffect, useState } from 'react';

import { estimateCurrentBlockheight } from '../blue_modules/BlueElectrum';
import { getLndStatus, LndStatus, onLndStatus } from '../blue_modules/ortix-lnd';
import loc from '../loc';

/** State of the Lightning node inside the app, updated live. */
export const useLndStatus = (): LndStatus => {
  const [status, setStatus] = useState(getLndStatus);
  useEffect(() => {
    setStatus(getLndStatus());
    return onLndStatus(setStatus);
  }, []);
  return status;
};

/** % of the blocks missing when the sync began: counting from block 0 it would read 99% from the first second. */
export const syncPercent = (from: number, height: number, total: number): number =>
  total > from ? Math.min(99, Math.max(0, Math.floor((100 * (height - from)) / (total - from)))) : 99;

export const lndStatusText = (status: LndStatus): string => {
  switch (status.phase) {
    case 'starting':
      return status.downloaded === undefined
        ? loc.ortix_ln.status_starting
        : loc.formatString(loc.ortix_ln.status_downloading, { percent: status.downloaded });
    case 'syncing': {
      if (!status.blockHeight) return loc.ortix_ln.status_starting;
      const total = Math.max(estimateCurrentBlockheight(), status.blockHeight);
      return loc.formatString(loc.ortix_ln.status_syncing, {
        height: status.blockHeight.toLocaleString(),
        total: total.toLocaleString(),
        percent: syncPercent(status.syncFrom ?? status.blockHeight, status.blockHeight, total),
      });
    }
    case 'ready':
      return loc.ortix_ln.status_ready;
    case 'error':
      return loc.ortix_ln.status_error;
    default:
      return loc.ortix_ln.status_off;
  }
};
