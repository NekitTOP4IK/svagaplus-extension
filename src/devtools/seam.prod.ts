/**
 * Prod-замена seam.ts. Заглушки объявляются с типом из шва, чтобы tsc ловил
 * расхождение сигнатур; импорт из seam.ts здесь только типовой и стирается.
 */
type Seam = typeof import('./seam');

export const startDevtoolsPopup: Seam['startDevtoolsPopup'] = () => undefined;
