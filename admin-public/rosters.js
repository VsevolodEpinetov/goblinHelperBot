import { ago, html, icon } from './ops.js';
import { capital, params, periodLabel } from './format.js';

const KIND_LABELS = { main: 'Главный зал', month: 'Месяц', collection: 'Коллекция', other: 'Чат' };
const KIND_ORDER = ['main', 'month', 'collection', 'other'];
const ROLE_LABELS = { creator: 'владелец', admin: 'админ', member: 'участник' };
const TIER_LABELS = { regular: 'обычный', plus: 'расширенный' };
const PEOPLE_FILTERS = [
  ['all', 'Все'],
  ['strangers', 'Бот не знает'],
  ['unpaid', 'Без оплаты'],
];
const CLOSED = 'Список участников закрыт: Гоблин Шеф здесь не админ. Попроси владельца чата дать ему права.';

function chatTitle(chat) {
  return chat.kind === 'month' && chat.period ? `${capital(periodLabel(chat.period))}, ${TIER_LABELS[chat.tier]}` : chat.title;
}

const sorted = (rows) =>
  KIND_ORDER.flatMap((kind) =>
    rows
      .filter((chat) => chat.kind === kind)
      .sort((left, right) => (kind === 'month' ? `${right.period}${right.tier}`.localeCompare(`${left.period}${left.tier}`) : left.title.localeCompare(right.title))),
  );

function personMarks(person) {
  if (person.expelled) return html`<span class="ops-status danger">${icon('log-out')}выгнан, ждёт Шефа</span>`;
  return html`${person.known ? '' : html`<span class="ops-status warn">${icon('circle-alert')}бот не знает</span>`}
    ${person.paid === false ? html`<span class="ops-status warn">${icon('wallet')}без оплаты</span>` : ''}`;
}

/**
 * Кто сейчас в чате: список с отбором и кнопкой «выгнать» в строке. Живёт внутри карточки
 * коллекции, месяца или чата; отбор хранится в адресе (`people`).
 */
export function rosterPeople(roster) {
  if (!roster) return html`<div class="ops-hint">Состав ещё не прочитан: агент приносит его раз в сутки.</div>`;
  if (!roster.readable) return html`<span class="ops-status warn">${icon('circle-alert')}${CLOSED}</span>`;
  const wanted = params().get('people') ?? 'all';
  const tabs = PEOPLE_FILTERS.filter(([value]) => value !== 'unpaid' || roster.kind === 'month');
  const view = tabs.some(([value]) => value === wanted) ? wanted : 'all';
  const people = roster.people.filter((person) => (view === 'strangers' ? !person.known : view === 'unpaid' ? person.paid === false : true));
  const counts = { all: roster.people.length, strangers: roster.strangers, unpaid: roster.unpaid };
  return html`<div class="ops-chips">
      ${tabs.map(([value, label]) => html`<button type="button" class="ops-chip" data-people="${value}" aria-pressed="${String(view === value)}">${label} · ${counts[value]}</button>`)}
    </div>
    ${people.length
      ? html`<div class="ops-table cols-roster-people">
          ${people.map(
            (person) => html`<div class="ops-tr">
              <div class="ops-cell">
                ${person.known
                  ? html`<a class="strong ops-ellipsis" href="?tab=members&id=${person.userId}" data-tab-link>${person.name}</a>`
                  : html`<div class="strong ops-ellipsis">${person.name}</div>`}
                <div class="ops-sub ops-ellipsis">${person.role === 'member' ? '' : `${ROLE_LABELS[person.role] ?? person.role} · `}${person.username ? `@${person.username} · ` : ''}<span class="mono">id ${person.userId}</span></div>
              </div>
              <span class="roster-marks">${personMarks(person)}
                ${person.expelled || person.role !== 'member'
                  ? ''
                  : html`<button type="button" class="ops-btn ghost icon" data-expel="${person.userId}" data-name="${person.name}" title="Выгнать отовсюду" aria-label="Выгнать ${person.name} отовсюду">${icon('log-out')}</button>`}</span>
            </div>`,
          )}
        </div>`
      : html`<div class="ops-empty">${icon('check')}Таких здесь нет</div>`}
    <div class="ops-hint">Прочитано ${roster.scannedAt ? ago(roster.scannedAt) : 'ещё не было'}${roster.bots ? ` · ботов в чате ${roster.bots}` : ''}${roster.gone ? ` · вышло с начала учёта: ${roster.gone}` : ''}</div>`;
}

/** Заголовок блока участников: число людей или пометка, что список закрыт. */
export function rosterTitle(roster) {
  if (!roster) return 'Участники канала';
  return roster.readable ? `Участники канала · ${roster.people.length}` : 'Участники канала';
}

/** Карточка чата вне месяцев и коллекций: главный зал и прочие. */
export function chatDrawer(chat) {
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${chat.title}</div>
        <div class="ops-meta"><span>${KIND_LABELS[chat.kind]}</span><span>Гоблин Шеф тут ${ROLE_LABELS[chat.lairRole] ?? chat.lairRole}</span><span class="mono">${chat.chatId}</span></div>
      </div>
      <button class="ops-btn ghost icon" data-close aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="ops-drawer-body">
      <div class="stack"><h3 class="section-title">${rosterTitle(chat).replace('канала', 'чата')}</h3>${rosterPeople(chat)}</div>
    </div>`;
}

/** Куда ведёт строка чата: в карточку коллекции, месяца или самого чата. */
function chatHref(chat) {
  if (chat.kind === 'collection' && chat.collectionId) return `?tab=collections&id=${chat.collectionId}`;
  if (chat.kind === 'month') return `?tab=months&id=${chat.period}&sub=${chat.tier}`;
  return `?tab=months&id=${chat.chatId}`;
}

/** Вкладка «Чаты» в карточке участника: где человек состоит прямо сейчас. */
export function memberChats(chats) {
  if (!chats.length) return html`<div class="ops-empty">${icon('users')}Ни в одном прочитанном чате логова его нет</div>`;
  return html`<div class="stack">
    <h3 class="section-title">Состоит в чатах · ${chats.length}</h3>
    <div class="list">
      ${sorted(chats).map(
        (chat) => html`<div class="list-row">
          <a class="grow ops-ellipsis" href="${chatHref(chat)}" data-tab-link>${chatTitle(chat)}</a>
          <span class="t3">${chat.role === 'member' ? KIND_LABELS[chat.kind] : `${KIND_LABELS[chat.kind]} · ${ROLE_LABELS[chat.role] ?? chat.role}`}</span>
        </div>`,
      )}
    </div>
  </div>`;
}
