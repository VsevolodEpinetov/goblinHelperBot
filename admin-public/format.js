import { html, number } from './ops.js';

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

export const DATE = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

const plain = (text) => text.toLowerCase().replace(/[^a-z0-9а-яё]/g, '');

/**
 * Подходит ли строка под поиск. Знаки, пробелы и «The» в начале не мешают:
 * «dragon trapper's lodge» и «the dtl» находят то же, что «Dragon Trappers Lodge» и «DTL».
 */
export function searchHit(texts, query) {
  const needle = query.trim().toLowerCase().replace(/^the\s+/, '');
  if (!needle) return true;
  const squeezed = plain(needle);
  // Короткое без пробелов совпало бы на стыке слов: «dtl» нашёлся бы внутри «Hand Tlaloc».
  return texts.filter(Boolean).some((text) => text.toLowerCase().includes(needle) || (squeezed.length >= 5 && plain(text).includes(squeezed)));
}

export const params = () => new URLSearchParams(location.search);
export const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** «1 студия», «2 студии», «5 студий». */
export function plural(count, [one, few, many]) {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return `${count} ${many}`;
  if (units === 1) return `${count} ${one}`;
  if (units >= 2 && units <= 4) return `${count} ${few}`;
  return `${count} ${many}`;
}

export function periodLabel(period) {
  const [year, month] = period.split('_');
  return `${MONTHS[Number(month) - 1]} ${year}`;
}

export function periodShift(period, months) {
  const [year, month] = period.split('_').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${date.getUTCFullYear()}_${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Месяцы человека по периодам: период → тарифы, обычный раньше расширенного. */
export function monthsByPeriod(months) {
  const byPeriod = new Map();
  for (const { period, tier } of months) byPeriod.set(period, [...(byPeriod.get(period) ?? []), tier]);
  for (const tiers of byPeriod.values()) tiers.sort((left, right) => (left === 'regular' ? -1 : right === 'regular' ? 1 : 0));
  return byPeriod;
}

/**
 * Что ещё можно выдать: месяцы от «через два» назад до 2019 года. Месяц с расширенным
 * открыт целиком и в список не идёт; с одним обычным — идёт, но выдать можно только расширенный.
 */
export function grantChoices(currentPeriod, months) {
  const owned = monthsByPeriod(months);
  const choices = [];
  for (let period = periodShift(currentPeriod, 2); period >= '2019_01'; period = periodShift(period, -1)) {
    const tiers = owned.get(period) ?? [];
    if (tiers.includes('plus')) continue;
    choices.push({ period, plusOnly: tiers.includes('regular') });
  }
  return choices;
}

export const tierLabel = (tier) => ({ regular: 'обычный', plus: 'расширенный' })[tier] ?? tier;
export const rub = (amount) => `${number(amount)} ₽`;
export const money = (amount, currency) =>
  currency === 'RUB' ? rub(amount) : currency === 'XTR' ? `${number(amount)} ★` : `${number(amount)} ${currency}`;
export const sourceLabel = (source) => ({ stars: 'звёзды', sbp: 'СБП', manual: 'вручную' })[source] ?? source;

export function userCell(person, sub) {
  return html`<div class="ops-cell">
    <div class="strong ops-ellipsis">${person.name}</div>
    <div class="ops-sub ops-ellipsis">${sub ?? (person.username ? `@${person.username}` : `id ${person.id}`)}</div>
  </div>`;
}

export const ROLE_LABELS = {
  super: 'Глава совета',
  adminPlus: 'Старший совета',
  admin: 'Совет',
  adminPolls: 'Ведущий опросов',
  adminKs: 'Хранитель кикстартеров',
  archivist: 'Архивариус',
  polls: 'Голосует в опросах',
  friend: 'Друг логова',
  goblin: 'Гоблин',
  preapproved: 'Одобрен, не платил',
  pending: 'Ждёт решения по заявке',
  rejected: 'Заявка отклонена',
  prereg: 'Предрегистрация',
  former: 'Бывший гоблин',
  protector: 'Защитник',
  banned: 'Заблокирован',
  selfbanned: 'Заблокировал бота',
  selfBanned: 'Заблокировал бота',
  newbie: 'Новичок',
  user: 'Пользователь',
  regular: 'Обычный',
  plus: 'Расширенный',
};

export const ROLE_RANK = { super: 3, adminPlus: 2, admin: 1 };
export const COUNCIL_ROLES = ['admin', 'adminPlus', 'super'];

/** То же, что GRANTABLE_ROLES в боте: состояния, которые ставят сами флоу, руками не выдаются. */
export const GRANTABLE_ROLES = ['goblin', 'preapproved', 'friend', 'polls', 'adminPolls', 'adminKs', 'archivist', 'admin', 'adminPlus'];

export const TROPHY_TITLES = { sbp_payment: 'Право на СБП', years_of_service: 'Старожил' };
