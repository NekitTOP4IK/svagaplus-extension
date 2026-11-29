import browser from '../../shared/browser';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from '../store';
import { COLORS } from './colors';
import { section, toggle, toolCard } from './controls';

export function vodSection(): HTMLElement {
  const color = COLORS.vod;
  const overlayOnly = toggle(false, (value) => {
    writeOverrides({ vodOverlayOnly: value }).catch(() => undefined);
  });

  const refresh = (): void => {
    readOverrides()
      .then((o) => overlayOnly.setAttribute('aria-checked', String(o.vodOverlayOnly)))
      .catch(() => undefined);
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && DEVTOOLS_KEY in changes) refresh();
  });
  refresh();

  return section('Анмут VOD', color, [
    toolCard({
      title: 'Только оверлей',
      hint: 'Без подмены сегментов: весь звук идёт через наложение. Обновите страницу записи.',
      color,
      control: overlayOnly,
    }),
  ]);
}
