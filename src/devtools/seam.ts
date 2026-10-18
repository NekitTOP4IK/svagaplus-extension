/**
 * Единственная точка, через которую продуктовый код обращается к инструментам
 * разработчика. В prod-сборке webpack подменяет этот модуль на seam.prod.ts с
 * пустыми заглушками, поэтому остальной код src/devtools/ в прод-бандлы не попадает.
 * Каждый экспорт здесь обязан иметь заглушку с тем же именем в seam.prod.ts.
 */
export const DEVTOOLS_MARKER = 'svp-devtools';

export type { DevOverrides } from './model';
export type { BackgroundDevDeps } from './background';
export type { ContentDevDeps } from './content';

export { startDevtoolsPopup } from './popup';
export {
  readDevOverrides,
  devOverridesChanged,
  effectiveInstallTarget,
  withLocalBanners,
  previewPlate,
  previewPopupNotice,
  dismissLocal,
  clearPreview,
  withRatingOverride,
} from './runtime';
export { handleDevtoolsMessage } from './background';
export { startDevtoolsContent, noteJoinAck } from './content';
