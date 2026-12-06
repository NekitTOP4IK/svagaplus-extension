import { glowPlate, motionAllowed } from '../update-notice/motion';
import { closeButton, element } from '../update-notice/render';
import { iconSvg } from './icons';
import { formatMaintenanceMeta, formatMaintenanceRange, type Banner, type BannerType } from './model';
import { renderMarkdown } from './markdown';

export type BannerVariant = 'compact' | 'expanded';

const STATUS_URL = 'https://status.svagaplus.com';

const TYPE_LABELS: Record<BannerType, string> = {
  info: 'Информация',
  tip: 'Совет',
  announcement: 'Объявление',
  success: 'Успех',
  warning: 'Предупреждение',
  danger: 'Важное',
  maintenance: 'Техработы',
};

const AFFECTED_LABELS: Record<string, string> = {
  obs_alerts: 'Алерты в OBS',
  chat_badges: 'Бейджи в чате',
  dashboard: 'Дашборд',
  tribute_webhooks: 'Вебхуки Tribute',
  extension: 'Расширение',
};

function statusLink(label: string): HTMLAnchorElement {
  const link = element('a', 'svp-notice__link', label);
  link.href = STATUS_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function affectedChips(banner: Banner): HTMLElement | null {
  const m = banner.maintenance;
  if (!m) return null;
  const labels = m.affected.map((key) => AFFECTED_LABELS[key]).filter((label): label is string => label !== undefined);
  if (m.affectedExtra) labels.push(m.affectedExtra);
  if (labels.length === 0) return null;
  const chips = element('div', 'svp-notice__chips');
  for (const label of labels) chips.append(element('span', 'svp-notice__chip', label));
  return chips;
}

function canDismiss(banner: Banner, now: number): boolean {
  if (!banner.dismissible) return false;
  const m = banner.maintenance;
  return !(m && now >= m.startsAt && now < m.endsAt);
}

export function renderBanner(
  banner: Banner,
  variant: BannerVariant,
  now: number,
  frontendUrl: string,
  onDismiss: () => void,
): HTMLElement {
  const root = element('div', `svp-notice svp-notice--${banner.type} svp-notice--${variant} svp-notice--wrap`);
  root.setAttribute('role', 'status');
  root.lang = 'ru';
  const body = element('div', 'svp-notice__body');
  root.append(element('span', 'svp-notice__bar'), body);

  const m = banner.maintenance;
  const close = canDismiss(banner, now) ? closeButton(onDismiss) : null;

  if (variant === 'compact') {
    body.append(iconSvg(banner.type, TYPE_LABELS[banner.type]));
    if (m) body.append(element('span', 'svp-notice__ver', formatMaintenanceMeta(m, now)));
    const text = element('span', 'svp-notice__text');
    if (m) text.append('Техработы — ');
    if (banner.title) text.append(element('span', 'svp-notice__lead', banner.title), ' ');
    text.append(renderMarkdown(banner.message, frontendUrl));
    body.append(text);
    if (close) body.append(close);
    return root;
  }

  body.classList.add('svp-notice__body--stack');
  const top = element('div', 'svp-notice__top');
  const heading = element('span', 'svp-notice__heading');
  const message = element('div', 'svp-notice__message');
  message.append(renderMarkdown(banner.message, frontendUrl));
  const title = banner.title ? element('div', 'svp-notice__title', banner.title) : null;
  if (m) {
    heading.append(
      iconSvg(banner.type, null),
      element('span', 'svp-notice__kind', TYPE_LABELS.maintenance),
      element('span', 'svp-notice__ver', formatMaintenanceRange(m)),
    );
  } else {
    top.classList.add('svp-notice__top--text');
    heading.classList.add('svp-notice__heading--text');
    heading.append(iconSvg(banner.type, TYPE_LABELS[banner.type]), title ?? message);
  }
  top.append(heading);
  if (close) top.append(close);
  body.append(top);

  if (m && title) body.append(title);
  if (m || title) body.append(message);

  const chips = affectedChips(banner);
  if (chips) body.append(chips);
  if (m) {
    const actions = element('div', 'svp-notice__actions');
    actions.append(statusLink('Статус сервиса ↗'));
    body.append(actions);
  }
  return root;
}

export function retryLabel(secondsLeft: number | null): string {
  return secondsLeft === null ? 'Подключение…' : `Повтор через ${secondsLeft} с…`;
}

export function renderConnectionLost(secondsLeft: number | null, onDismiss: () => void): HTMLElement {
  const root = element('div', 'svp-notice svp-notice--offline svp-notice--compact svp-notice--wrap svp-notice--multiline');
  root.setAttribute('role', 'status');
  root.lang = 'ru';
  const body = element('div', 'svp-notice__body');
  root.append(element('span', 'svp-notice__bar'), body);

  const lines = element('span', 'svp-notice__lines');
  lines.append(element('span', 'svp-notice__text', 'Потеряно соединение с сервером.'));
  const second = element('span', 'svp-notice__sub');
  second.append(element('span', 'svp-notice__muted', retryLabel(secondsLeft)));
  second.append(statusLink('Статус ↗'));
  lines.append(second);

  body.append(iconSvg('offline', null), lines, closeButton(onDismiss));
  return root;
}

const MORPH_OUT_MS = 160;
const MORPH_IN_MS = 280;

function restoredParts(msLeft: number, onDismiss: () => void): Node[] {
  const timer = element('span', 'svp-notice__timer');
  timer.style.animationDuration = `${Math.max(0, msLeft)}ms`;
  return [
    iconSvg('online', null),
    element('span', 'svp-notice__text', 'Соединение восстановлено!'),
    closeButton(onDismiss),
    timer,
  ];
}

export function renderConnectionRestored(until: number, now: number, onDismiss: () => void): HTMLElement {
  const root = element('div', 'svp-notice svp-notice--restored svp-notice--compact svp-notice--wrap');
  root.setAttribute('role', 'status');
  root.lang = 'ru';
  const body = element('div', 'svp-notice__body');
  body.append(...restoredParts(until - now, onDismiss));
  root.append(element('span', 'svp-notice__bar'), body);
  return root;
}

/** Перекрашивает плашку потери на месте: пересоздание дало бы скачок вместо перехода. */
export function morphToRestored(root: HTMLElement, until: number, onDismiss: () => void): void {
  const body = root.querySelector<HTMLElement>('.svp-notice__body');
  if (!body) return;
  const swap = (): void => {
    if (root.classList.contains('svp-notice--restored')) return;
    root.classList.remove('svp-notice--offline', 'svp-notice--multiline');
    root.classList.add('svp-notice--restored');
    body.replaceChildren(...restoredParts(until - Date.now(), onDismiss));
    glowPlate(root);
  };
  if (!motionAllowed(root)) {
    swap();
    return;
  }

  const from = body.offsetHeight;
  const fading = [...body.children].map((child) => child.animate(
    [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }],
    { duration: MORPH_OUT_MS, easing: 'ease-in', fill: 'forwards' },
  ));
  Promise.all(fading.map((animation) => animation.finished))
    .then(() => {
      swap();
      const to = body.offsetHeight;
      body.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: MORPH_IN_MS, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      for (const child of body.children) {
        if (child.classList.contains('svp-notice__timer')) continue;
        child.animate(
          [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
          { duration: MORPH_IN_MS, easing: 'ease-out' },
        );
      }
    })
    .catch(swap);
}
