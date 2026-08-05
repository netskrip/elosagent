import { useState } from 'react';
import { getBootstrapStatus } from '../api';
import { useT } from '../i18n';

/**
 * Bootstrap failed → the app renders but every /api call would 401, which used
 * to look like a random broken state. Say what happened and how to fix it.
 * Overlaid (fixed) so it works on every screen without disturbing layouts that
 * assume a full-height viewport. Never shows tokens or header values.
 */
export default function BootstrapNotice() {
  const t = useT();
  const [dismissed, setDismissed] = useState(false);
  const status = getBootstrapStatus();
  if (dismissed || status === 'ok' || status === 'pending') return null;
  const forbidden = status === 'forbidden';
  return (
    <div className="conn-banner conn-banner-fixed" role="alert">
      <span className="conn-banner-icon" aria-hidden="true">⚠</span>
      <div className="conn-banner-body">
        <strong>{forbidden ? t('bootstrap.forbiddenTitle') : t('bootstrap.unreachableTitle')}</strong>
        <p>{forbidden ? t('bootstrap.forbiddenBody') : t('bootstrap.unreachableBody')}</p>
        {forbidden && (
          <p className="conn-banner-detail">{t('bootstrap.customOrigin')}: <code>ELOS_FRONTEND_ORIGIN</code></p>
        )}
      </div>
      <div className="conn-banner-actions">
        <button type="button" className="btn btn-sm" onClick={() => setDismissed(true)}>{t('common.close')}</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => window.location.reload()}>{t('conn.reload')}</button>
      </div>
    </div>
  );
}