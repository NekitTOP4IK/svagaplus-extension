import browser from '../../shared/browser';
import { normalizeTwitchLogin } from '../../shared/twitch';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from '../store';
import { COLORS } from './colors';
import { button, input, row, section, toolCard } from './controls';

function score(field: HTMLInputElement): number | null {
  const value = Number(field.value.trim());
  return field.value.trim() !== '' && Number.isSafeInteger(value) ? value : null;
}

function ratingForm(color: string): HTMLElement {
  const login = input('логин');
  const swag = input('свагометр', '', 'number');
  const social = input('соц. рейтинг', '', 'number');
  const error = document.createElement('div');
  error.className = 'svp-dt-error';
  error.hidden = true;
  const fail = (text: string): void => {
    error.textContent = text;
    error.hidden = false;
  };

  const apply = button('Применить', () => {
    error.hidden = true;
    const who = normalizeTwitchLogin(login.value);
    const swagScore = score(swag);
    const socialScore = score(social);
    if (!who) return fail('Это не похоже на логин Twitch');
    if (swagScore === null || socialScore === null) return fail('Оценки должны быть целыми числами');
    readOverrides()
      .then((o) => writeOverrides({ ratings: { ...o.ratings, [who]: { swag: swagScore, social: socialScore } } }))
      .catch(() => fail('Не удалось сохранить'));
  });

  const form = document.createElement('div');
  form.className = 'svp-dt-form';
  form.append(login, row(swag, social), row(apply), error);
  return toolCard({
    title: 'Подмена рейтинга',
    hint: 'Накладывается на ответ сервера; карточку пользователя надо переоткрыть',
    color,
    stacked: true,
    control: form,
  });
}

function ratingList(color: string): HTMLElement {
  const list = document.createElement('div');
  list.className = 'svp-dt-list';
  const card = toolCard({ title: 'Подменённые рейтинги', color, stacked: true, control: list });

  const remove = (login: string): void => {
    readOverrides()
      .then((o) => {
        const { [login]: _removed, ...rest } = o.ratings;
        return writeOverrides({ ratings: rest });
      })
      .catch(() => undefined);
  };

  const refresh = (): void => {
    readOverrides()
      .then((o) => {
        const entries = Object.entries(o.ratings);
        card.hidden = entries.length === 0;
        list.replaceChildren(...entries.map(([login, rating]) => {
          const name = document.createElement('span');
          name.className = 'svp-dt-list__name';
          name.textContent = `${login} · свагометр ${rating.swag} · соц. ${rating.social}`;
          return row(name, button('Убрать', () => remove(login)));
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

export function ratingsSection(): HTMLElement {
  const color = COLORS.overrides;
  return section('Рейтинг', color, [ratingForm(color), ratingList(color)]);
}
