import browser from '../../shared/browser';
import { getUpdateState, setBannerDismissed, setUpdateState } from '../../shared/storage';
import type { Banner, BannerTarget, BannerType } from '../../features/banners/model';
import type { NoticeTone } from '../../features/update-notice/model';
import { nextLocalBannerId } from '../model';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from '../store';
import { COLORS } from './colors';
import { button, input, row, section, select, toggle, toolCard } from './controls';

const TYPES: Array<[BannerType, string]> = [
  ['info', 'info'],
  ['warning', 'warning'],
  ['danger', 'danger'],
  ['success', 'success'],
  ['tip', 'tip'],
  ['announcement', 'announcement'],
  ['maintenance', 'maintenance'],
];

const TONES: Array<[NoticeTone, string]> = [
  ['update', 'доступно обновление'],
  ['warning', 'версия не поддерживается'],
  ['success', 'обновление завершено'],
];

function labelled(text: string, control: HTMLElement): HTMLElement {
  const label = document.createElement('label');
  label.className = 'svp-dt-labelled';
  const caption = document.createElement('span');
  caption.textContent = text;
  label.append(caption, control);
  return label;
}

function localTime(ms: number): string {
  const date = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function localBannerForm(color: string): HTMLElement {
  const type = select(TYPES, 'info', () => syncMaintenance());
  const title = input('заголовок (необязательно)');
  const message = input('текст, поддерживает markdown');
  let dismissible = true;
  const targets = new Set<BannerTarget>(['chat', 'popup']);
  const dismissToggle = toggle(true, (value) => {
    dismissible = value;
  });
  const targetToggle = (target: BannerTarget): HTMLElement => toggle(true, (value) => {
    if (value) targets.add(target);
    else targets.delete(target);
  });
  const now = Date.now();
  const startsAt = input('', localTime(now + 10 * 60_000), 'datetime-local');
  const endsAt = input('', localTime(now + 70 * 60_000), 'datetime-local');
  const maintenance = row(labelled('начало', startsAt), labelled('конец', endsAt));
  const error = document.createElement('div');
  error.className = 'svp-dt-error';
  error.hidden = true;

  function syncMaintenance(): void {
    maintenance.hidden = type.value !== 'maintenance';
  }
  syncMaintenance();

  const fail = (text: string): void => {
    error.textContent = text;
    error.hidden = false;
  };

  const show = button('Показать', () => {
    error.hidden = true;
    if (!message.value.trim()) return fail('Нужен текст');
    if (!targets.size) return fail('Выберите хотя бы одно место');
    const bannerType = type.value as BannerType;
    let schedule: Banner['maintenance'] = null;
    if (bannerType === 'maintenance') {
      const start = Date.parse(startsAt.value);
      const end = Date.parse(endsAt.value);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return fail('Конец должен быть позже начала');
      schedule = { startsAt: start, endsAt: end, affected: [], affectedExtra: null };
    }
    readOverrides()
      .then((o) => {
        const banner: Banner = {
          id: nextLocalBannerId(o),
          type: bannerType,
          title: title.value.trim() || null,
          message: message.value.trim(),
          dismissible,
          targets: [...targets],
          maintenance: schedule,
        };
        return writeOverrides({ localBanners: [...o.localBanners, banner] });
      })
      .catch(() => fail('Не удалось сохранить'));
  });

  const form = document.createElement('div');
  form.className = 'svp-dt-form';
  form.append(
    labelled('тип', type),
    title,
    message,
    row(labelled('можно закрыть', dismissToggle), labelled('чат', targetToggle('chat')), labelled('попап', targetToggle('popup'))),
    maintenance,
    row(show),
    error,
  );
  return toolCard({ title: 'Локальный баннер', hint: 'Добавляется к серверным и проходит ту же очередь', color, stacked: true, control: form });
}

function localBannerList(color: string): HTMLElement {
  const list = document.createElement('div');
  list.className = 'svp-dt-list';
  const card = toolCard({ title: 'Локальные баннеры', color, stacked: true, control: list });

  const remove = (id: number): void => {
    readOverrides()
      .then((o) => writeOverrides({
        localBanners: o.localBanners.filter((banner) => banner.id !== id),
        localDismissed: o.localDismissed.filter((entry) => entry !== id),
      }))
      .catch(() => undefined);
  };

  const refresh = (): void => {
    readOverrides()
      .then((o) => {
        card.hidden = o.localBanners.length === 0;
        list.replaceChildren(...o.localBanners.map((banner) => {
          const name = document.createElement('span');
          name.className = 'svp-dt-list__name';
          const closed = o.localDismissed.includes(banner.id) ? ' · закрыт' : '';
          name.textContent = `${banner.type} · ${banner.title ?? banner.message}${closed}`;
          return row(name, button('Убрать', () => remove(banner.id)));
        }));
      })
      .catch(() => undefined);
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && DEVTOOLS_KEY in changes) refresh();
  });
  refresh();
  return card;
}

const SCENARIO_LOST_MS = 4000;

function setPreview(patch: { update?: NoticeTone | null; connection?: boolean; restoredAt?: number | null }): void {
  readOverrides()
    .then((o) => writeOverrides({ preview: { ...o.preview, ...patch } }))
    .catch(() => undefined);
}

async function restoreDismissed(): Promise<void> {
  await setBannerDismissed([]);
  const updates = await getUpdateState();
  await setUpdateState({ ...updates, dismissed: {} });
  await writeOverrides({ localDismissed: [] });
}

export function bannersSection(): HTMLElement {
  const color = COLORS.banners;
  const tone = select(TONES, 'update', () => undefined);
  return section('Баннеры', color, [
    localBannerForm(color),
    localBannerList(color),
    toolCard({
      title: 'Плашки обновления',
      hint: 'Предпросмотр поверх очереди, в чате и попапе',
      color,
      stacked: true,
      control: row(tone, button('Показать', () => setPreview({ update: tone.value as NoticeTone })), button('Убрать', () => setPreview({ update: null }))),
    }),
    toolCard({
      title: 'Баннер соединения',
      hint: 'Только картинка, сокет не трогается. «Восстановить» переводит показанную потерю в «восстановлено»',
      color,
      stacked: true,
      control: row(
        button('Потеря', () => setPreview({ connection: true, restoredAt: null })),
        button('Восстановить', () => setPreview({ connection: false, restoredAt: Date.now() })),
        button('Убрать', () => setPreview({ connection: false, restoredAt: null })),
      ),
    }),
    toolCard({
      title: 'Сценарий потеря → восстановление',
      hint: 'Потеря на 4 с с отсчётом, затем переход. Можно закрыть попап и смотреть в чат',
      color,
      control: button('Запустить', () => setPreview({ connection: false, restoredAt: Date.now() + SCENARIO_LOST_MS })),
    }),
    toolCard({
      title: 'Скрытые баннеры',
      hint: 'Сбросить «закрыл» у баннеров и плашек обновления',
      color,
      control: button('Вернуть скрытые', () => {
        restoreDismissed().catch(() => undefined);
      }),
    }),
  ]);
}
