import { ago, classes, html, icon } from './ops.js';
import { capital, params, periodLabel } from './format.js';

const KIND_LABELS = { main: 'Главный зал', month: 'Месяц', collection: 'Коллекция', other: 'Прочий' };
const KIND_ORDER = ['main', 'month', 'collection', 'other'];
const ROLE_LABELS = { creator: 'владелец', admin: 'админ', member: 'участник' };
const TIER_LABELS = { regular: 'обычный', plus: 'расширенный' };
const FILTERS = [
  ['all', 'Все'],
  ['month', 'Месяцы'],
  ['collection', 'Коллекции'],
  ['other', 'Прочие'],
  ['strangers', 'Есть чужие'],
  ['unpaid', 'Есть без оплаты'],
  ['closed', 'Не прочитаны'],
];
const PEOPLE_FILTERS = [
  ['all', 'Все'],
  ['strangers', 'Бот не знает'],
  ['unpaid', 'Без оплаты'],
];

function chatTitle(chat) {
  return chat.kind === 'month' && chat.period ? `${capital(periodLabel(chat.period))}, ${TIER_LABELS[chat.tier]}` : chat.title;
}

function shown(items) {
  const query = params();
  const filter = query.get('filter') ?? 'all';
  const text = (query.get('q') ?? '').trim().toLowerCase();
  return items.filter((chat) => {
    if (text && !`${chat.title} ${chatTitle(chat)}`.toLowerCase().includes(text)) return false;
    if (filter === 'strangers') return chat.strangers > 0;
    if (filter === 'unpaid') return chat.unpaid > 0;
    if (filter === 'closed') return !chat.readable;
    if (filter === 'all') return true;
    return chat.kind === filter || (filter === 'other' && chat.kind === 'main');
  });
}

const sorted = (rows) =>
  KIND_ORDER.flatMap((kind) =>
    rows
      .filter((chat) => chat.kind === kind)
      .sort((left, right) => (kind === 'month' ? `${right.period}${right.tier}`.localeCompare(`${left.period}${left.tier}`) : left.title.localeCompare(right.title))),
  );

const warnCount = (count) => (count ? html`<span class="ops-status warn">${icon('circle-alert')}${count}</span>` : html`<span class="t3">—</span>`);

export function rostersTable(data) {
  const openId = params().get('id');
  const narrow = Boolean(openId);
  const rows = sorted(shown(data.items));
  if (!data.items.length) return html`<div class="ops-empty">${icon('users')}Составы ещё не прочитаны: агент приносит их раз в сутки</div>`;
  if (!rows.length) return html`<div class="ops-empty">${icon('search-x')}Под отбор ничего не попало</div>`;
  return html`<div class="${classes('ops-table', narrow ? 'cols-rosters-narrow' : 'cols-rosters')}">
    <div class="ops-tr ops-thead"><span>Чат</span>
      ${narrow ? html`<span class="right">Людей</span>` : html`<span>Что это</span><span class="right">Людей</span><span>Бот не знает</span><span>Без оплаты</span><span class="right">Прочитан</span>`}</div>
    ${rows.map(
      (chat) => html`<div class="${classes('ops-tr clickable', chat.chatId === openId && 'is-selected')}" data-open-id="${chat.chatId}">
        <div class="ops-cell"><div class="strong ops-ellipsis">${chatTitle(chat)}</div>
          ${chat.kind === 'month' ? html`<div class="ops-sub ops-ellipsis">${chat.title}</div>` : ''}</div>
        ${narrow
          ? html`<span class="num right">${chat.readable ? chat.members ?? '' : '—'}</span>`
          : html`<span class="t2">${KIND_LABELS[chat.kind]}</span>
              <span class="num right">${chat.members ?? ''}</span>
              ${chat.readable
                ? html`<span>${warnCount(chat.strangers)}</span><span>${chat.kind === 'month' ? warnCount(chat.unpaid) : ''}</span>`
                : html`<span class="t3 rosters-closed">список закрыт: Гоблин Шеф тут не админ</span>`}
              <span class="right t3">${chat.scannedAt ? ago(chat.scannedAt) : ''}</span>`}
      </div>`,
    )}
  </div>`;
}

export function rostersView(data) {
  const query = params();
  const filter = query.get('filter') ?? 'all';
  const people = data.items.reduce((sum, chat) => sum + (chat.readable ? chat.members ?? 0 : 0), 0);
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <label class="ops-input ops-search">${icon('search')}<input id="roster-search" type="search" placeholder="Название чата" value="${query.get('q') ?? ''}" autocomplete="off" /></label>
        <div class="ops-chips">
          ${FILTERS.map(([value, label]) => html`<button type="button" class="ops-chip" data-filter="filter" data-value="${value}" aria-pressed="${String(filter === value)}">${label}</button>`)}
        </div>
        <span class="grow"></span>
        <span class="t3">чатов ${data.items.length} · мест в них ${people}</span>
      </div>
    </div>
    <div id="rosters-table"></div>`;
}

function personMarks(person) {
  if (person.expelled) return html`<span class="ops-status danger">${icon('log-out')}выгнан, ждёт Шефа</span>`;
  return html`${person.known ? '' : html`<span class="ops-status warn">${icon('circle-alert')}бот не знает</span>`}
    ${person.paid === false ? html`<span class="ops-status warn">${icon('wallet')}без оплаты</span>` : ''}`;
}

export function rosterDrawer(chat) {
  const view = params().get('sub') ?? 'all';
  const people = chat.people.filter((person) => (view === 'strangers' ? !person.known : view === 'unpaid' ? person.paid === false : true));
  const counts = { all: chat.people.length, strangers: chat.strangers, unpaid: chat.unpaid };
  const tabs = PEOPLE_FILTERS.filter(([value]) => value !== 'unpaid' || chat.kind === 'month');
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${chatTitle(chat)}</div>
        <div class="ops-meta"><span>${KIND_LABELS[chat.kind]}</span>${chat.kind === 'month' ? html`<span>${chat.title}</span>` : ''}<span class="mono">${chat.chatId}</span></div>
      </div>
      <button class="ops-btn ghost icon" data-close aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="ops-drawer-body">
      <dl class="kv">
        <dt>Людей</dt><dd><span class="num strong">${chat.members ?? '—'}</span>${chat.bots ? html` <span class="t3">· ботов ${chat.bots}</span>` : ''}</dd>
        <dt>Гоблин Шеф</dt><dd>${ROLE_LABELS[chat.lairRole] ?? chat.lairRole}</dd>
        <dt>Прочитан</dt><dd>${chat.scannedAt ? ago(chat.scannedAt) : 'ещё нет'}${chat.gone ? html` <span class="t3">· вышло с начала учёта: ${chat.gone}</span>` : ''}</dd>
      </dl>
      ${chat.readable
        ? html`<div class="stack">
            <div class="ops-chips">
              ${tabs.map(([value, label]) => html`<button type="button" class="ops-chip" data-sub="${value}" aria-pressed="${String(view === value)}">${label} · ${counts[value]}</button>`)}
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
                        ${person.expelled || person.role === 'creator'
                          ? ''
                          : html`<button type="button" class="ops-btn ghost icon" data-expel="${person.userId}" data-name="${person.name}" title="Выгнать отовсюду" aria-label="Выгнать ${person.name} отовсюду">${icon('log-out')}</button>`}</span>
                    </div>`,
                  )}
                </div>`
              : html`<div class="ops-empty">${icon('check')}Таких здесь нет</div>`}
          </div>`
        : html`<span class="ops-status warn">${icon('circle-alert')}Список участников закрыт: Гоблин Шеф здесь не админ. Попроси владельца чата дать ему права.</span>`}
    </div>`;
}

/** Вкладка «Чаты» в карточке участника: где человек состоит прямо сейчас. */
export function memberChats(chats) {
  if (!chats.length) return html`<div class="ops-empty">${icon('users')}Ни в одном прочитанном чате логова его нет</div>`;
  return html`<div class="stack">
    <h3 class="section-title">Состоит в чатах · ${chats.length}</h3>
    <div class="list">
      ${sorted(chats).map(
        (chat) => html`<div class="list-row">
          <a class="grow ops-ellipsis" href="?tab=rosters&id=${chat.chatId}" data-tab-link>${chatTitle(chat)}</a>
          <span class="t3">${chat.role === 'member' ? KIND_LABELS[chat.kind] : `${KIND_LABELS[chat.kind]} · ${ROLE_LABELS[chat.role] ?? chat.role}`}</span>
        </div>`,
      )}
    </div>
  </div>`;
}
