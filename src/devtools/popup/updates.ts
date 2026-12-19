import browser from '../../shared/browser';
import { FRONTEND_URL } from '../../shared/config';
import { getUpdateState, UPDATE_STATE_KEY } from '../../shared/storage';
import { deriveNotice } from '../../features/update-notice/model';
import { isVersion, type InstallOverride } from '../model';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from '../store';
import { COLORS } from './colors';
import { button, info, input, row, section, select, setInfo, toolCard } from './controls';

const INSTALL_OPTIONS: Array<[string, string]> = [
  ['auto', 'Авто'],
  ['store', 'Chrome Web Store'],
  ['zip', 'zip'],
  ['firefox', 'Firefox'],
];

function clock(ms: number): string {
  return ms ? new Date(ms).toLocaleTimeString('ru-RU', { hour12: false }) : 'ещё не проверяли';
}

async function recheck(): Promise<void> {
  await browser.runtime.sendMessage({ type: 'devtools:checkUpdate' }).catch(() => undefined);
}

export function updatesSection(): HTMLElement {
  const manifestVersion = browser.runtime.getManifest().version;
  const color = COLORS.updates;

  const versionField = input(manifestVersion);
  const apply = button('Применить', () => {
    const value = versionField.value.trim();
    if (!isVersion(value)) {
      versionField.setAttribute('aria-invalid', 'true');
      return;
    }
    versionField.removeAttribute('aria-invalid');
    writeOverrides({ version: value }).then(recheck).catch(() => undefined);
  });
  const reset = button('Сбросить', () => {
    versionField.value = '';
    versionField.removeAttribute('aria-invalid');
    writeOverrides({ version: null }).then(recheck).catch(() => undefined);
  });
  versionField.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') apply.click();
  });
  versionField.addEventListener('input', () => versionField.removeAttribute('aria-invalid'));

  const install = select(INSTALL_OPTIONS, 'auto', (value) => {
    const installTarget = value === 'auto' ? null : value as InstallOverride;
    writeOverrides({ installTarget }).then(recheck).catch(() => undefined);
  });

  const status = info(['…']);

  const refresh = (): void => {
    Promise.all([getUpdateState(), readOverrides()])
      .then(([state, overrides]) => {
        if (document.activeElement !== versionField) versionField.value = overrides.version ?? '';
        install.value = overrides.installTarget ?? 'auto';
        const current = overrides.version ?? manifestVersion;
        const notice = deriveNotice(state, current, Date.now(), FRONTEND_URL);
        setInfo(status, [
          `версия: ${current}${overrides.version ? ` (манифест ${manifestVersion})` : ''}`,
          `проверено: ${clock(state.checkedAt)}`,
          `сервер: версия ${state.release?.version ?? '—'}, min ${state.release?.minVersion ?? '—'}`,
          `плашка: ${notice?.tone ?? 'нет'}`,
        ]);
      })
      .catch(() => undefined);
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (UPDATE_STATE_KEY in changes || DEVTOOLS_KEY in changes)) refresh();
  });
  refresh();

  return section('Обновления', color, [
    toolCard({
      title: 'Версия',
      hint: 'Расширение считает себя этой версией и сразу проверяет обновления',
      color,
      stacked: true,
      control: row(versionField, apply, reset),
    }),
    toolCard({ title: 'Тип установки', hint: 'Какую сборку искать на сервере', color, control: install }),
    toolCard({ title: 'Состояние', color, stacked: true, control: status }),
  ]);
}
