/**
 * Prod-замена seam.ts. Заглушки объявляются с типом из шва, чтобы tsc ловил
 * расхождение сигнатур; импорт из seam.ts здесь только типовой и стирается.
 */
import type { DevOverrides } from './model';

type Seam = typeof import('./seam');

const NO_OVERRIDES: DevOverrides = {
  version: null,
  installTarget: null,
  localBanners: [],
  localDismissed: [],
  preview: { update: null, connection: false },
  ratings: {},
};

export const startDevtoolsPopup: Seam['startDevtoolsPopup'] = () => undefined;
export const readDevOverrides: Seam['readDevOverrides'] = () => Promise.resolve(NO_OVERRIDES);
export const devOverridesChanged: Seam['devOverridesChanged'] = () => false;
export const effectiveInstallTarget: Seam['effectiveInstallTarget'] = (real) => Promise.resolve(real);
export const handleDevtoolsMessage: Seam['handleDevtoolsMessage'] = () => undefined;
