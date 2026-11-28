import browser from '../../shared/browser';
import { FRONTEND_URL } from '../../shared/config';
import { getUpdateState, setUpdateState, UPDATE_STATE_KEY } from '../../shared/storage';
import { clearPreview, devOverridesChanged, previewPopupNotice, readDevOverrides } from '../../devtools/seam';
import { deriveNotice, dismissNotice, type UpdateNotice } from './model';
import { renderNotice } from './render';

export function startPopupUpdateNotice(container: HTMLElement): void {
  const manifestVersion = browser.runtime.getManifest().version;
  let notice: UpdateNotice | null = null;
  let previewed = false;

  const dismiss = (): void => {
    const seen = notice;
    if (!seen) return;
    if (previewed) {
      clearPreview('update');
      return;
    }
    getUpdateState()
      .then((state) => setUpdateState(dismissNotice(state, seen, Date.now())))
      .catch(() => undefined);
  };

  const refresh = (): void => {
    Promise.all([getUpdateState(), readDevOverrides()])
      .then(([state, overrides]) => {
        const current = overrides.version ?? manifestVersion;
        const now = Date.now();
        const preview = previewPopupNotice(overrides, current, now);
        previewed = preview !== null;
        notice = preview ?? deriveNotice(state, current, now, FRONTEND_URL);
        if (notice) container.replaceChildren(renderNotice(notice, 'expanded', dismiss));
        else container.replaceChildren();
      })
      .catch(() => undefined);
  };

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (UPDATE_STATE_KEY in changes || devOverridesChanged(changes))) refresh();
  });
  refresh();
}
