import browser from '../../shared/browser';
import { setExtensionSettings } from '../../shared/storage';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from '../store';
import { COLORS } from './colors';
import { button, row, section, toggle, toolCard } from './controls';

export function vodSection(): HTMLElement {
  const color = COLORS.vod;
  const overlayOnly = toggle(false, (value) => {
    writeOverrides({ vodOverlayOnly: value }).catch(() => undefined);
  });

  const offerStatus = document.createElement('span');
  const resetOffer = button('Вернуть', () => {
    setExtensionSettings({ vodServerAudioOffered: false, vodServerAudioEnabled: false })
      .then(() => {
        offerStatus.textContent = 'Готово';
      })
      .catch(() => {
        offerStatus.textContent = 'Ошибка';
      });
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
    toolCard({
      title: 'Предложение серверного звука',
      hint: 'Выключает серверный звук и снимает отметку о показе. Обновите страницу записи.',
      color,
      control: row(resetOffer, offerStatus),
    }),
  ]);
}
