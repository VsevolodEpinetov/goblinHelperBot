import { ago, classes, clock, fullTime, html, icon, number, raw } from './ops.js';
import { memberChats, rosterPeople } from './rosters.js';
import {
  COUNCIL_ROLES,
  DATE,
  ROLE_LABELS,
  ROLE_RANK,
  TROPHY_TITLES,
  capital,
  money,
  monthsByPeriod,
  params,
  periodLabel,
  rub,
  searchHit,
  sourceLabel,
  tierLabel,
  userCell,
} from './format.js';
import { mediaSrc } from './cover.js';
import { deferControl } from './dues.js';

const waitingTime = (iso) => html`<span class="num">${ago(iso).replace(' назад', '')}</span>`;
const closeButton = html`<button class="ops-btn ghost icon" data-close title="Закрыть (Esc)" aria-label="Закрыть">${icon('x')}</button>`;

function counted(value, label, count, attn) {
  return html`<button type="button" data-filter="status" data-value="${value}" aria-pressed="${String(params().get('status') === value || (!params().get('status') && value === 'pending'))}">${label}
    <span class="${classes('ops-count', attn && count && 'attn')}">${count}</span></button>`;
}

function closedLine(item) {
  const who = item.decided?.by?.name;
  return html`<span class="ops-status">${icon('archive')}Закрыт без сообщения${who ? ` · ${who}` : ''}${item.decided ? `, ${clock(item.decided.at)}` : ''}</span>`;
}

function decidedLine(item, okLabel, failLabel, okStatus) {
  const ok = item.status === okStatus;
  const who = item.decided?.by?.name ?? (item.decided ? 'агент' : null);
  return html`<span class="${classes('ops-status', ok ? 'ok' : 'danger')}">
    ${icon(ok ? 'circle-check' : 'circle-x')}${ok ? okLabel : failLabel}${who ? ` · ${who}` : ''}${item.decided ? `, ${clock(item.decided.at)}` : ''}</span>`;
}

// --- сводка ---------------------------------------------------------------

export function deskView(data) {
  const { summary } = data;
  const waiting = [
    ...data.applications.map((item) => ({ kind: 'applications', item })),
    ...data.sbp.map((item) => ({ kind: 'sbp', item })),
  ].sort((left, right) => Date.parse(left.item.at) - Date.parse(right.item.at));
  const monthName = periodLabel(summary.period).split(' ')[0];
  const attnHealth = summary.health.some((check) => check.level !== 'ok');
  return html`<div class="ops-toolbar">
      <div class="ops-kpis">
        ${waiting.length
          ? html`<span class="ops-kpi attn">${icon('circle-alert')}Ждут решения <b>${waiting.length}</b></span><span class="ops-kpi-sep"></span>`
          : ''}
        <span class="ops-kpi">Оплатили ${monthName} <b>${summary.paid}</b></span>
        <span class="ops-kpi">из них расширенный <b>${summary.plus}</b></span>
        <span class="ops-kpi-sep"></span>
        <span class="ops-kpi">Оплат за месяц <b>${summary.payments.count}</b>
          <span class="t3">· ${number(summary.payments.stars)} ★ · ${number(summary.payments.rub)} ₽</span></span>
        <span class="ops-kpi">Заявок за неделю <b>${summary.applicationsWeek}</b></span>
      </div>
    </div>
    <div class="${classes('ops-group-head', waiting.length && 'attn')}">${icon('inbox')}Ждут решения</div>
    <div class="ops-table cols-desk">
      ${waiting.length
        ? waiting.map(({ kind, item }) =>
            kind === 'applications'
              ? html`<div class="ops-tr clickable" data-open-tab="applications" data-open-id="${item.id}">
                  <span class="ops-status warn">${icon('scroll-text')}Заявка</span>
                  ${userCell(item.person)}
                  <span class="ops-ellipsis t2">${item.tale ?? 'без рассказа'}</span>
                  <span class="right">${waitingTime(item.at)}</span>
                </div>`
              : html`<div class="ops-tr clickable" data-open-tab="sbp" data-open-id="${item.id}">
                  <span class="ops-status warn">${icon('banknote')}СБП</span>
                  ${userCell(item.person)}
                  <span class="t2">${sbpSubject(item)} · <span class="num">${rub(item.amount)}</span></span>
                  <span class="right">${waitingTime(item.at)}</span>
                </div>`,
          )
        : html`<div class="ops-empty inline">${icon('check')}Ничего не ждёт</div>`}
    </div>
    <div class="${classes('ops-group-head', attnHealth && 'attn')}">${icon('stethoscope')}Логово</div>
    <div class="ops-table">
      ${summary.health.map(
        (check) => html`<div class="ops-tr" style="--cols: minmax(0, 1fr)">
          <span class="${classes('ops-status', check.level)}">${icon(check.level === 'ok' ? 'circle-check' : 'circle-alert')}${check.text}</span>
        </div>`,
      )}
    </div>
    <div class="ops-group-head">${icon('history')}Последние действия
      <span class="grow"></span><a href="?tab=journal" data-tab="journal">Весь журнал</a></div>
    ${journalTable(data.journal)}`;
}

// --- заявки ---------------------------------------------------------------

export function applicationsView(data) {
  const status = params().get('status') ?? 'pending';
  const decided = status !== 'pending';
  const openId = Number(params().get('id'));
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <div class="ops-seg" role="group" aria-label="Статус заявок">
          ${counted('pending', 'Ждут', data.counts.pending, true)}
          ${counted('approved', 'Одобрены', data.counts.approved)}
          ${counted('rejected', 'Отклонены', data.counts.rejected)}
        </div>
        ${decided && data.items.length >= 200 ? html`<span class="ops-hint">Показаны последние 200</span>` : ''}
      </div>
    </div>
    <div class="${classes('ops-table', decided ? 'cols-apps-done' : 'cols-apps')}">
      <div class="ops-tr ops-thead">
        <span>№</span><span>Кто</span><span>Рассказ</span>${decided ? html`<span>Решил</span>` : ''}<span class="right">${decided ? 'Подана' : 'Ждёт'}</span>
      </div>
      ${data.items.length
        ? data.items.map(
            (item) => html`<div class="${classes('ops-tr clickable', item.id === openId && 'is-selected')}" data-open-id="${item.id}">
              <span class="num t3">${item.id}</span>
              ${userCell(item.person)}
              <span class="ops-ellipsis t2">${item.tale ?? 'без рассказа'}</span>
              ${decided ? html`<span class="t2 ops-ellipsis">${item.decided ? `${item.decided.by?.name ?? 'агент'} · ${clock(item.decided.at)}` : '—'}</span>` : ''}
              <span class="right">${decided ? html`<span class="num t3">${clock(item.at)}</span>` : waitingTime(item.at)}</span>
            </div>`,
          )
        : html`<div class="ops-empty">${icon('check')}${decided ? 'Пока пусто' : 'Все заявки разобраны'}</div>`}
    </div>`;
}

export function applicationDrawer(item) {
  const pending = item.status === 'pending';
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">Заявка №${item.id} · ${item.person.name}</div>
        <div class="ops-meta">${item.person.username ? html`<a href="https://t.me/${item.person.username}" target="_blank" rel="noopener">@${item.person.username}</a>` : 'без юзернейма'}
          <a href="?tab=members&id=${item.person.id}" data-tab-link>карточка</a>
          <span class="mono">id ${item.person.id}</span>
          <button class="ops-btn ghost icon sm" data-copy="${item.person.id}" title="Скопировать id" aria-label="Скопировать id">${icon('copy')}</button>
        </div>
      </div>
      ${closeButton}
    </div>
    <div class="ops-drawer-body">
      ${pending ? '' : decidedLine(item, 'Одобрена', 'Отклонена', 'approved')}
      <dl class="kv">
        <dt>Подана</dt><dd>${fullTime(item.at)}</dd>
        ${pending ? html`<dt>Ждёт</dt><dd>${ago(item.at).replace(' назад', '')}</dd>` : ''}
      </dl>
      <div class="stack">
        <h3 class="section-title">Рассказ</h3>
        <div class="ops-text">${item.tale ?? 'Рассказа нет'}</div>
      </div>
    </div>
    ${pending
      ? html`<div class="ops-drawer-foot">
          <button class="ops-btn primary" data-action="application-approve" data-id="${item.id}">${icon('check')}Одобрить</button>
          <button class="ops-btn" data-action="application-reject" data-id="${item.id}">${icon('x')}Отклонить</button>
          <span class="ops-hint grow">Человеку сразу уйдёт ответ от бота</span>
        </div>`
      : ''}`;
}

// --- СБП ------------------------------------------------------------------

export function sbpView(data) {
  const status = params().get('status') ?? 'pending';
  const pending = status === 'pending';
  const openId = Number(params().get('id'));
  const narrow = Boolean(openId);
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <div class="ops-seg" role="group" aria-label="Статус переводов">
          ${counted('pending', 'Ждут', data.counts.pending, true)}
          ${counted('completed', 'Зачтены', data.counts.completed)}
          ${counted('failed', 'Не зачтены', data.counts.failed)}
          ${counted('closed', 'Закрыты', data.counts.closed)}
        </div>
      </div>
    </div>
    <div class="ops-table cols-sbp" style="${narrow ? '--cols: 64px minmax(0, 1fr) 120px' : ''}">
      <div class="ops-tr ops-thead">
        <span>№</span><span>Кто</span>${narrow ? '' : html`<span>Месяц</span>`}<span class="right">Сумма</span>${narrow ? '' : html`<span class="right">${pending ? 'Ждёт' : 'Подан'}</span>`}
      </div>
      ${data.items.length
        ? data.items.map(
            (item) => html`<div class="${classes('ops-tr clickable', item.id === openId && 'is-selected')}" data-open-id="${item.id}">
              <span class="num t3">${item.id}</span>
              ${userCell(item.person)}
              ${narrow ? '' : html`<span class="t2 ops-ellipsis">${sbpSubject(item)}</span>`}
              <span class="num right">${item.amount ? rub(item.amount) : '—'}</span>
              ${narrow ? '' : html`<span class="right">${pending ? waitingTime(item.at) : html`<span class="num t3">${clock(item.at)}</span>`}</span>`}
            </div>`,
          )
        : html`<div class="ops-empty">${icon('check')}${pending ? 'Все переводы разобраны' : 'Пока пусто'}</div>`}
    </div>`;
}

/** За что перевод: месяц с уровнем или коллекция. */
function sbpSubject(item) {
  return item.collection ? `Коллекция «${item.collection}»` : `${capital(periodLabel(item.period))}, ${tierLabel(item.tier)}`;
}

export function sbpDrawer(item) {
  const pending = item.status === 'pending';
  const duplicate = item.collection ? item.ownsCollection : item.owned.includes('plus') || (item.tier === 'regular' && item.owned.includes('regular'));
  const upgrade = !duplicate && item.tier === 'plus' && item.owned.includes('regular');
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">Перевод №${item.id} · ${item.person.name}</div>
        <div class="ops-meta"><a href="?tab=members&id=${item.person.id}" data-tab-link>${item.person.username ? `@${item.person.username}` : 'карточка'}</a>
          <span class="mono">id ${item.person.id}</span></div>
      </div>
      ${closeButton}
    </div>
    <div class="ops-drawer-body">
      ${pending ? '' : item.status === 'closed' ? closedLine(item) : decidedLine(item, 'Зачтён', 'Не зачтён', 'completed')}
      ${duplicate && pending
        ? html`<span class="ops-status danger">${icon('circle-alert')}${item.collection ? 'Вход в коллекцию у человека уже есть' : `${capital(periodLabel(item.period))} у человека уже открыт`} — зачесть нельзя, перевод вернуть руками</span>`
        : ''}
      <dl class="kv">
        <dt>Ждём сумму</dt><dd><span class="num strong">${item.amount ? rub(item.amount) : 'не задана'}</span></dd>
        <dt>${item.collection ? 'Коллекция' : 'Месяц'}</dt><dd>${item.collection ?? `${capital(periodLabel(item.period))}, ${tierLabel(item.tier)}`}${upgrade ? html` <span class="t3">· обычный уже есть</span>` : ''}${item.kind === 'old' ? html` <span class="t3">· старый архив</span>` : ''}</dd>
        <dt>Прислал</dt><dd>${fullTime(item.at)}</dd>
      </dl>
      <div class="stack">
        <h3 class="section-title">Скриншот перевода</h3>
        ${item.hasProof
          ? html`<img class="proof-image" src="/api/sbp/proof?id=${item.id}" alt="Скриншот перевода №${item.id}" data-proof />`
          : html`<span class="ops-hint">Скриншот прислан до того, как админка начала их хранить — он в чате совета</span>`}
      </div>
    </div>
    ${pending
      ? html`<div class="ops-drawer-foot">
          <button class="ops-btn primary" data-action="sbp-confirm" data-id="${item.id}" ${duplicate ? raw('disabled') : ''}>${icon('check')}Зачесть</button>
          <button class="ops-btn" data-action="sbp-reject" data-id="${item.id}">${icon('x')}Не зачитывать</button>
          <button class="ops-btn ghost" data-action="sbp-close" data-id="${item.id}" title="Человеку ничего не придёт, месяц не откроется">${icon('archive')}Закрыть без сообщения</button>
        </div>`
      : ''}`;
}

// --- участники ------------------------------------------------------------

export function memberStatus(member, period) {
  const roles = member.roles;
  // В списке тариф месяца уже посчитан сервером, в карточке — по списку месяцев.
  const tiers = member.months ? member.months.filter((entry) => entry.period === period).map((entry) => entry.tier) : [member.current].filter(Boolean);
  const currentTier = tiers.includes('plus') ? 'plus' : (tiers[0] ?? null);
  if (roles.includes('banned')) return html`<span class="ops-status danger">${icon('ban')}Заблокирован</span>`;
  if (roles.some((role) => COUNCIL_ROLES.includes(role))) return html`<span class="ops-status accent">${icon('crown')}Совет</span>`;
  if (roles.includes('friend')) return html`<span class="ops-status ok">${icon('handshake')}Друг логова</span>`;
  if (currentTier) return html`<span class="ops-status ok">${icon('circle-check')}${capital(periodLabel(period).split(' ')[0])}, ${tierLabel(currentTier)}</span>`;
  if (roles.includes('pending')) return html`<span class="ops-status warn">${icon('hourglass')}Ждёт решения</span>`;
  if (roles.includes('preapproved')) return html`<span class="ops-status warn">${icon('hourglass')}Одобрен, не платил</span>`;
  return html`<span class="ops-status muted">${icon('circle-dashed')}Месяц не оплачен</span>`;
}

export const MEMBER_FILTERS = [
  ['all', 'Все', () => true],
  ['paid', 'Оплатили месяц', (member) => Boolean(member.current)],
  ['plus', 'Расширенный', (member) => member.current === 'plus'],
  ['unpaid', 'Не оплатили', (member) => !member.current && !member.roles.some((role) => ['banned', 'admin', 'adminPlus', 'super', 'friend'].includes(role)) && member.monthsCount > 0],
  ['friends', 'Друзья', (member) => member.roles.includes('friend')],
  ['council', 'Совет', (member) => member.roles.some((role) => COUNCIL_ROLES.includes(role))],
  ['banned', 'Заблокированы', (member) => member.roles.includes('banned')],
];

export const MEMBERS_SHOWN = 300;

export function membersView() {
  const filter = params().get('filter') ?? 'all';
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <label class="ops-input ops-search">${icon('search')}<input id="member-search" type="search"
          placeholder="Имя, @юзернейм или id" autocomplete="off" value="${params().get('q') ?? ''}" /></label>
        <div class="ops-chips" role="group" aria-label="Кого показать">
          ${MEMBER_FILTERS.map(
            ([value, label]) => html`<button type="button" class="ops-chip" data-filter="filter" data-value="${value}" aria-pressed="${String(filter === value)}">${label}</button>`,
          )}
        </div>
      </div>
    </div>
    <div id="members-table"></div>`;
}

export function membersTable(data) {
  const filter = params().get('filter') ?? 'all';
  const query = (params().get('q') ?? '').trim().toLowerCase().replace(/^@/, '');
  const test = MEMBER_FILTERS.find(([value]) => value === filter)?.[2] ?? (() => true);
  const rows = data.items.filter(
    (member) => test(member) && (!query || `${member.name} ${member.username ?? ''} ${member.id}`.toLowerCase().includes(query)),
  );
  const openId = Number(params().get('id'));
  const narrow = Boolean(openId);
  return html`<div class="${classes('ops-table', narrow ? 'cols-members-narrow' : 'cols-members')}">
    <div class="ops-tr ops-thead">
      <span>Кто</span><span>Статус</span>
      ${narrow ? '' : html`<span>Ступень</span><span class="right">Месяцев</span><span class="right">Последняя оплата</span>`}
    </div>
    ${rows.length
      ? rows.slice(0, MEMBERS_SHOWN).map(
          (member) => html`<div class="${classes('ops-tr clickable', member.id === openId && 'is-selected')}" data-open-id="${member.id}">
            ${userCell(member)}
            <span>${memberStatus(member, data.period)}</span>
            ${narrow
              ? ''
              : html`<span class="t2">${member.tierTitle}, ур. ${member.level}</span>
                <span class="num right">${member.monthsCount}</span>
                <span class="num right t3">${member.lastPaymentAt ? clock(member.lastPaymentAt) : '—'}</span>`}
          </div>`,
        )
      : html`<div class="ops-empty">${icon('search-x')}Никого не нашлось</div>`}
    ${rows.length > MEMBERS_SHOWN ? html`<div class="ops-empty inline">Показаны первые ${MEMBERS_SHOWN} из ${rows.length} — уточни поиск</div>` : ''}
  </div>`;
}

/** Отсрочка: совет и друзья логова не платят, им она ни к чему. */
function deferralBlock(member) {
  if (member.roles.some((role) => [...COUNCIL_ROLES, 'friend'].includes(role))) return '';
  return html`<div class="stack">
    <h3 class="section-title">Отсрочка до конца</h3>
    ${deferControl({ userId: member.id, until: member.deferral.until, choices: member.deferral.choices })}
    <span class="ops-hint">Бот не напоминает об оплате, из группы за неоплату не убираем. В каналы месяца без оплаты не пускаем.</span>
  </div>`;
}

/** Изгнание: человека убирают из всех чатов логова. Что уже сделано, видно по счётчикам. */
function expulsionBlock(member) {
  const expulsion = member.expulsion;
  const inChats = (member.chats ?? []).length;
  if (!expulsion) {
    return html`<div class="ops-line">
      <button class="ops-btn" data-action="expel">${icon('log-out')}Выгнать отовсюду</button>
      <span class="ops-hint">${inChats ? `Уберём из всех чатов логова (сейчас состоит в ${inChats}) и заблокируем в боте` : 'В чатах логова его сейчас нет; закроем вход во все и заблокируем в боте'}</span>
    </div>`;
  }
  return html`<div class="ops-line">
      <span class="ops-status danger">${icon('log-out')}Выгнан ${fullTime(expulsion.at)}</span>
      <button class="ops-btn" data-action="pardon">${icon('lock-open')}Снять изгнание</button>
    </div>
    <div class="ops-hint">Закрыто чатов: ${expulsion.done} из ${expulsion.total}${expulsion.queued ? `. Ещё ${expulsion.queued} ждут Гоблин Шефа: он проходит по ним раз в час` : ''}${expulsion.failed.length ? `. Не вышло в ${expulsion.failed.length}` : ''}.</div>
    ${expulsion.failed.length
      ? html`<div class="list">${expulsion.failed.map((chat) => html`<div class="list-row"><span class="grow ops-ellipsis">${chat.title}</span><span class="t3">${chat.note ?? 'не вышло'}</span></div>`)}</div>`
      : ''}`;
}

const MEMBER_TABS = [
  ['overview', 'Обзор'],
  ['months', 'Месяцы и коллекции'],
  ['rewards', 'Свитки и трофеи'],
  ['payments', 'Платежи'],
  ['chats', 'Чаты'],
  ['journal', 'Журнал'],
];

export function memberDrawer(member, context) {
  const sub = params().get('sub') ?? 'overview';
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${member.name}</div>
        <div class="ops-meta">
          ${member.username ? html`<a href="https://t.me/${member.username}" target="_blank" rel="noopener">@${member.username}</a>` : ''}
          <span class="mono">id ${member.id}</span>
          <button class="ops-btn ghost icon sm" data-copy="${member.id}" title="Скопировать id" aria-label="Скопировать id">${icon('copy')}</button>
        </div>
      </div>
      <button class="ops-btn ghost icon" data-copy-link title="Скопировать ссылку на карточку" aria-label="Скопировать ссылку">${icon('link')}</button>
      ${closeButton}
    </div>
    <div class="drawer-tabs">
      <div class="ops-seg sm" role="group" aria-label="Раздел карточки">
        ${MEMBER_TABS.map(([value, label]) => html`<button type="button" data-sub="${value}" aria-pressed="${String(sub === value)}">${label}</button>`)}
      </div>
    </div>
    <div class="ops-drawer-body">${memberSection(member, sub, context)}</div>`;
}

function memberSection(member, sub, context) {
  if (sub === 'months') return memberMonths(member, context);
  if (sub === 'rewards') return memberRewards(member, context);
  if (sub === 'payments') return memberPayments(member);
  if (sub === 'chats') return memberChats(member.chats ?? []);
  if (sub === 'journal') {
    if (!context.journal) return html`<div class="ops-loading"><div class="ops-skeleton"></div><div class="ops-skeleton"></div></div>`;
    return context.journal.length
      ? html`<div class="list">${context.journal.map(
          (entry) => html`<div class="list-row"><div class="grow"><div>${journalAction(entry)}</div>
            <div class="ops-sub">${journalDetail(entry)}</div></div>
            <div class="right"><div class="t2">${entry.actorName ?? 'агент'}</div><div class="ops-sub num">${clock(entry.at)}</div></div></div>`,
        )}</div>`
      : html`<div class="ops-empty">${icon('history')}Совет с этим человеком ещё ничего не делал</div>`;
  }
  const myRank = Math.max(0, ...context.myRoles.map((role) => ROLE_RANK[role] ?? 0));
  const targetRank = Math.max(0, ...member.roles.map((role) => ROLE_RANK[role] ?? 0));
  const self = member.id === context.myId;
  const lockedReason = self ? 'Свои роли менять нельзя' : targetRank >= myRank ? 'Человек рангом не ниже тебя' : null;
  const banned = member.roles.includes('banned');
  return html`${memberStatus(member, context.period)}
    <dl class="kv">
      <dt>В логове с</dt><dd>${member.joinedAt ? DATE.format(new Date(member.joinedAt)) : '—'}</dd>
      <dt>Ступень</dt><dd>${member.rank.tierTitle}, уровень ${member.rank.level} · <span class="num">${number(member.rank.xp)}</span> опыта</dd>
      <dt>Свитки</dt><dd>простых <span class="num">${member.scrolls.common}</span>, редких <span class="num">${member.scrolls.rare}</span></dd>
      ${member.application ? html`<dt>Заявка</dt><dd><a href="?tab=applications&status=${member.application.status}&id=${member.application.id}" data-tab-link>№${member.application.id}</a></dd>` : ''}
    </dl>
    ${deferralBlock(member)}
    <div class="stack">
      <h3 class="section-title">Роли</h3>
      <div class="list">
        ${member.roles.filter((role) => role !== 'banned').length
          ? member.roles
              .filter((role) => role !== 'banned')
              .map((role) => {
                const reason = lockedReason ?? ((ROLE_RANK[role] ?? 0) >= myRank ? 'Роль не ниже твоей' : null);
                return html`<div class="list-row">
                  <span class="role-tag grow">${ROLE_LABELS[role] ?? role} <span class="mono t3">${role}</span></span>
                  ${reason
                    ? html`<span class="ops-hint">${reason}</span>`
                    : html`<button class="ops-btn ghost sm" data-action="role-remove" data-role="${role}">${icon('minus')}Снять</button>`}
                </div>`;
              })
          : html`<div class="list-row t3">Ролей нет</div>`}
      </div>
      ${lockedReason
        ? ''
        : html`<div class="ops-field">
            <span class="ops-label">Выдать роль</span>
            <div data-slot="role-select"></div>
            <span class="ops-hint">Только роли ниже твоей. Состояния вроде «ждёт решения» ставит сам бот.</span>
          </div>`}
    </div>
    ${lockedReason
      ? ''
      : html`<div class="stack">
          <h3 class="section-title">Доступ</h3>
          <div class="ops-line" ${member.expulsion ? 'hidden' : ''}>
            ${banned
              ? html`<span class="ops-status danger">${icon('ban')}Заблокирован</span>
                <button class="ops-btn" data-action="unban">${icon('lock-open')}Разблокировать</button>`
              : html`<button class="ops-btn" data-action="ban">${icon('ban')}Заблокировать</button>
                <span class="ops-hint">Бот перестанет отвечать, ключи не выдаются</span>`}
          </div>
          ${expulsionBlock(member)}
        </div>`}`;
}

const COLLECTION_SOURCE = { stars: 'купил за звёзды', sbp: 'перевёл по СБП', council: 'впустил совет' };

/** Коллекции, в которые у человека есть вход. Кто сидит в канале без записи, виден во вкладке «Чаты». */
function memberCollections(member) {
  const owned = member.collections ?? [];
  return html`<div class="stack">
    <h3 class="section-title">Коллекции · ${owned.length}</h3>
    <div class="list">
      ${owned.length
        ? owned.map(
            (entry) => html`<div class="list-row">
              <a class="grow ops-ellipsis" href="?tab=collections&id=${entry.collectionId}" data-tab-link>${entry.studio}</a>
              <span class="t3">${COLLECTION_SOURCE[entry.source]} · ${entry.joined ? 'в канале' : 'ещё не вошёл'}</span>
              <button class="ops-btn ghost sm" data-action="collection-revoke" data-collection="${entry.collectionId}" data-studio="${entry.studio}">${icon('minus')}Забрать</button>
            </div>`,
          )
        : html`<div class="list-row t3">Ни одной коллекции не куплено и не выдано</div>`}
    </div>
  </div>`;
}

function memberMonths(member, context) {
  const { period, tier } = context.grant;
  const choice = context.grantChoice;
  const owned = [...monthsByPeriod(member.months)];
  return html`<div class="stack">
      <h3 class="section-title">Открытые месяцы · ${owned.length}</h3>
      <div class="list">
        ${owned.length
          ? owned.map(
              ([ownedPeriod, tiers]) => html`<div class="list-row month-head">
                  <span class="grow">${capital(periodLabel(ownedPeriod))}</span>
                  ${tiers.includes('plus') ? '' : html`<span class="t3">нет расширенного</span>`}
                </div>
                ${tiers.map(
                  (ownedTier) => html`<div class="list-row month-tier">
                    <span class="grow t2">${capital(tierLabel(ownedTier))}</span>
                    <button class="ops-btn ghost sm" data-action="month-revoke" data-period="${ownedPeriod}" data-tier="${ownedTier}">${icon('minus')}Забрать</button>
                  </div>`,
                )}`,
            )
          : html`<div class="list-row t3">Ни одного месяца</div>`}
      </div>
    </div>
    <div class="stack">
      <h3 class="section-title">Выдать месяц</h3>
      ${choice
        ? html`<div class="ops-field"><span class="ops-label">Месяц</span><div data-slot="period-select"></div></div>
            <div class="ops-field"><span class="ops-label">Тариф</span>
              <div class="ops-seg" role="group" aria-label="Тариф">
                ${['regular', 'plus'].map(
                  (option) => html`<button type="button" data-grant-tier="${option}" aria-pressed="${String(tier === option)}" ${choice.plusOnly && option === 'regular' ? raw('disabled') : ''}>${tierLabel(option)}</button>`,
                )}
              </div>
            </div>
            <div class="ops-line">
              <button class="ops-btn primary" data-action="month-grant">${icon('key-round')}Выдать и отправить ключ</button>
              <span class="ops-hint">${choice.plusOnly ? `Обычный за ${periodLabel(period)} уже открыт` : 'Расширенный открывает и обычный'}</span>
            </div>`
        : html`<p class="t3">Все месяцы у человека уже открыты.</p>`}
    </div>
    ${memberCollections(member)}`;
}

function memberRewards(member, context) {
  const has = (key) => member.trophies.some((trophy) => trophy.key === key);
  return html`<div class="stack">
      <h3 class="section-title">Свитки</h3>
      <dl class="kv">
        <dt>Простые</dt><dd class="num">${member.scrolls.common}</dd>
        <dt>Редкие</dt><dd class="num">${member.scrolls.rare}</dd>
      </dl>
      <div class="ops-field"><span class="ops-label">Выдать свитки</span>
        <div class="ops-line">
          <div class="ops-seg" role="group" aria-label="Вид свитка">
            ${[['common', 'простой'], ['rare', 'редкий']].map(([kind, label]) => html`<button type="button" data-scroll-kind="${kind}" aria-pressed="${String(context.grant.scrollKind === kind)}">${label}</button>`)}
          </div>
          <label class="ops-input amount-input"><input id="scroll-amount" type="number" min="1" max="10" value="${context.grant.scrollAmount}" aria-label="Сколько" /></label>
          <button class="ops-btn primary" data-action="scroll-grant">${icon('plus')}Выдать</button>
        </div>
        <span class="ops-hint">Человеку уйдёт «Совет отсыпал тебе свитков»</span>
      </div>
    </div>
    <div class="stack">
      <h3 class="section-title">Трофеи · ${member.trophies.length}</h3>
      <div class="list">
        ${member.trophies.length
          ? member.trophies.map((trophy) => html`<div class="list-row"><span class="grow">${trophy.title}</span><span class="t3 num">${clock(trophy.at)}</span></div>`)
          : html`<div class="list-row t3">Трофеев пока нет</div>`}
      </div>
      <div class="ops-line">
        ${Object.entries(TROPHY_TITLES).map(([key, title]) =>
          has(key) ? '' : html`<button class="ops-btn" data-action="trophy" data-key="${key}">${icon('plus')}${title}</button>`,
        )}
      </div>
      <span class="ops-hint">Остальные трофеи бот выдаёт сам, по порогам</span>
    </div>`;
}

function memberPayments(member) {
  return member.payments.length
    ? html`<div class="ops-table cols-payments">
        <div class="ops-tr ops-thead"><span>№</span><span>Когда</span><span>Что</span><span class="right">Сумма</span></div>
        ${member.payments.map(
          (payment) => html`<div class="ops-tr">
            <span class="num t3">${payment.id}</span>
            <span class="num t2">${clock(payment.at)}</span>
            <span class="ops-cell"><div>${payment.period ? `${capital(periodLabel(payment.period))}${payment.tier ? `, ${tierLabel(payment.tier)}` : ''}` : member.paidCollections?.[payment.id] ? `Коллекция «${member.paidCollections[payment.id]}»` : payment.kind === 'col' ? 'Коллекция' : payment.kind}</div>
              <div class="ops-sub">${sourceLabel(payment.source)}${payment.status === 'completed' ? '' : payment.status === 'pending' ? ' · ждёт' : payment.status === 'closed' ? ' · закрыт вручную' : ' · не прошёл'}</div></span>
            <span class="${classes('num right', payment.status !== 'completed' && 't3')}">${money(payment.amount, payment.currency)}</span>
          </div>`,
        )}
      </div>`
    : html`<div class="ops-empty">${icon('wallet')}Платежей не было</div>`;
}

// --- месяцы ---------------------------------------------------------------

function chatStatus(tierInfo) {
  return tierInfo.chatId
    ? html`<span class="ops-status ok">${icon('circle-check')}привязан</span>`
    : html`<span class="ops-status danger">${icon('circle-alert')}не привязан</span>`;
}

/** Сумма по обоим каналам месяца из прочитанных составов. */
function monthCount(month, rosters, field) {
  return ['regular', 'plus'].reduce((sum, tier) => sum + (rosters?.[month[tier].chatId]?.[field] ?? 0), 0);
}

export function monthsView(data) {
  const openId = params().get('id');
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <span class="ops-status ok">${icon('bot')}Каналы заводит агент на два месяца вперёд</span>
      </div>
    </div>
    ${(data.chats ?? []).length
      ? html`<div class="ops-table" style="--cols: minmax(130px, 1fr) ${openId ? '' : '160px '}90px">
          <div class="ops-tr ops-thead"><span>Чат</span>${openId ? '' : html`<span>Что это</span>`}<span class="right">Людей</span></div>
          ${data.chats.map(
            (chat) => html`<div class="${classes('ops-tr clickable', chat.chatId === openId && 'is-selected')}" data-open-id="${chat.chatId}">
              <span class="strong ops-ellipsis">${chat.title}</span>
              ${openId ? '' : html`<span class="t2">${chat.kind === 'main' ? 'Главный зал' : 'Чат вне месяцев'}</span>`}
              <span class="num right">${chat.readable ? chat.members : '—'}</span>
            </div>`,
          )}
        </div>`
      : ''}
    <div class="ops-table" style="--cols: minmax(130px, 1fr) 140px 140px ${openId ? '' : '90px 90px 90px 110px 90px'}">
      <div class="ops-tr ops-thead"><span>Месяц</span><span>Канал, обычный</span><span>Группа, расширенный</span>
        ${openId ? '' : html`<span class="right">Вошли</span><span class="right">Оплатили</span><span class="right">В каналах</span><span>Без оплаты</span><span class="right">Релизов</span>`}</div>
      ${data.items.map((month) => {
        const attn = month.period <= data.period && (!month.regular.chatId || !month.plus.chatId);
        return html`<div class="${classes('ops-tr clickable', month.period === openId && 'is-selected', attn && month.period !== openId && 'is-attn')}" data-open-id="${month.period}">
          <span class="strong">${capital(periodLabel(month.period))}</span>
          <span>${chatStatus(month.regular)}</span>
          <span>${chatStatus(month.plus)}</span>
          ${openId
            ? ''
            : html`<span class="num right">${month.regular.joined + month.plus.joined}</span>
              <span class="num right">${month.regular.paid + month.plus.paid}</span>
              <span class="num right">${monthCount(month, data.rosters, 'members') || ''}</span>
              <span>${monthCount(month, data.rosters, 'unpaid') ? html`<span class="ops-status warn">${icon('wallet')}${monthCount(month, data.rosters, 'unpaid')}</span>` : ''}</span>
              <span class="num right">${month.releases.length}</span>`}
        </div>`;
      })}
    </div>`;
}

const MONTH_TABS = ['overview', 'regular', 'plus'];

export function monthDrawer(month, context) {
  const { titles, rosters } = context;
  const wanted = params().get('sub');
  const sub = MONTH_TABS.includes(wanted) ? wanted : 'overview';
  const inChannel = (tier) => rosters[month[tier].chatId];
  const tabLabel = (tier) => {
    const roster = inChannel(tier);
    return `${capital(tierLabel(tier))}${roster?.readable ? ` · ${roster.members}` : ''}`;
  };
  const tierBlock = (tier) => {
    const info = month[tier];
    const command = `/this_is ${month.period} ${tier}`;
    return html`<div class="stack">
      <h3 class="section-title">${capital(tierLabel(tier))}</h3>
      <dl class="kv">
        <dt>Чат</dt><dd>${info.chatId
          ? html`${titles[info.chatId] ?? html`<span class="t3">бот не видит чат</span>`} <span class="mono t3">${info.chatId}</span>`
          : html`<span class="ops-status danger">${icon('circle-alert')}Не привязан: оплатившим не уйдёт ключ</span>`}</dd>
        <dt>Вошли по ключу</dt><dd class="num">${info.joined}</dd>
        <dt>Оплатили</dt><dd class="num">${info.paid}</dd>
        ${inChannel(tier)?.readable
          ? html`<dt>Сейчас в канале</dt><dd><span class="num">${inChannel(tier).members}</span>${inChannel(tier).unpaid ? html` <span class="ops-status warn">${icon('wallet')}без оплаты ${inChannel(tier).unpaid}</span>` : ''}
              <button type="button" class="ops-btn ghost sm" data-sub="${tier}">${icon('users')}Кто в канале</button></dd>`
          : ''}
        ${info.chatId
          ? ''
          : html`<dt>Привязать руками</dt>
            <dd><div class="ops-line"><span class="mono">${command}</span>
              <button class="ops-btn ghost icon sm" data-copy="${command}" title="Скопировать команду" aria-label="Скопировать команду">${icon('copy')}</button></div>
              <div class="ops-hint">Агент создаст канал при следующем прогоне. Нужно раньше — отправь команду в готовом чате и подтверди кнопкой бота</div></dd>`}
      </dl>
    </div>`;
  };
  return html`<div class="ops-drawer-head">
      <div class="grow"><div class="ops-drawer-title">${capital(periodLabel(month.period))}</div>
        <div class="ops-meta mono">${month.period}</div></div>
      ${closeButton}
    </div>
    <div class="drawer-tabs">
      <div class="ops-seg sm" role="group" aria-label="Раздел карточки">
        <button type="button" data-sub="overview" aria-pressed="${String(sub === 'overview')}">Обзор</button>
        <button type="button" data-sub="regular" aria-pressed="${String(sub === 'regular')}">${tabLabel('regular')}</button>
        <button type="button" data-sub="plus" aria-pressed="${String(sub === 'plus')}">${tabLabel('plus')}</button>
      </div>
    </div>
    ${sub === 'overview' ? '' : html`<div class="ops-drawer-body"><div class="stack">
      ${!month[sub].chatId
        ? html`<div class="ops-hint">Канал этого уровня ещё не привязан.</div>`
        : context.loading ? html`<div class="ops-loading"><div class="ops-skeleton"></div><div class="ops-skeleton"></div><div class="ops-skeleton"></div></div>` : rosterPeople(context.roster)}
    </div></div>`}
    <div class="ops-drawer-body" ${sub === 'overview' ? '' : 'hidden'}>
      ${tierBlock('regular')}
      ${tierBlock('plus')}
      <div class="stack">
        <h3 class="section-title">Релизы в мини-апке · ${month.releases.length}</h3>
        <div class="list">${month.releases.length
          ? month.releases.map((release) =>
              release.url
                ? html`<a class="list-row link-row" href="${release.url}" target="_blank" rel="noopener"><span class="grow">${release.studio}</span><span class="t3">${icon('external-link')}пост в канале</span></a>`
                : html`<div class="list-row"><span class="grow">${release.studio}</span><span class="t3">поста нет</span></div>`,
            )
          : html`<div class="list-row t3">Релизы этого месяца в мини-апку не публиковались</div>`}</div>
      </div>
    </div>`;
}

// --- релизы ---------------------------------------------------------------

const STALE_POST = 'В посте канала прежняя обложка';

function releaseThumb(release) {
  return release.cover
    ? html`<img class="release-thumb" src="${mediaSrc(release.cover)}" alt="" loading="lazy" />`
    : html`<span class="release-thumb empty">${icon('image')}</span>`;
}

export const RELEASE_TIERS = [
  ['all', 'Все'],
  ['regular', 'Обычная группа'],
  ['plus', 'Расширенная'],
];

/** Поиск и выбор месяца живут отдельно от таблицы: иначе поле теряет фокус на каждой букве. */
export function releasesView(data) {
  if (!data.items.length) return html`<div class="ops-empty">${icon('package')}Релизы в Логово ещё не публиковались</div>`;
  return html`<div class="ops-toolbar">
      <div class="ops-row">
        <label class="ops-input ops-search">${icon('search')}<input id="release-search" type="search" placeholder="Студия или название пака" value="${params().get('q') ?? ''}" autocomplete="off" /></label>
        <div class="release-month" data-slot="release-month"></div>
        <div class="ops-seg" role="group" aria-label="Куда идёт релиз">
          ${RELEASE_TIERS.map(([value, label]) => html`<button type="button" data-release-tier="${value}" aria-pressed="${String((params().get('tier') ?? 'all') === value)}">${label}</button>`)}
        </div>
        <div class="ops-row release-recheck" data-slot="release-recheck"></div>
      </div>
    </div>
    <div id="releases-table"></div>`;
}

const releaseMatches = (release, needle) =>
  searchHit([release.studio, release.pack, ...(release.also ?? [])], needle);

/**
 * Месяцы свёрнуты, кроме последнего и тех, что раскрыли руками (`open`).
 * Поиск или выбранный месяц раскрывают всё найденное: искомое не должно прятаться под заголовком.
 */
export function releasesTable(data, open) {
  const query = params();
  const openId = Number(query.get('id'));
  const narrow = Boolean(openId);
  const needle = (query.get('q') ?? '').trim().toLowerCase();
  const month = query.get('month');
  const tier = query.get('tier');
  const narrowed = Boolean(needle || month);
  const items = data.items.filter(
    (release) => (!month || release.period === month) && (!tier || release.tier === tier) && releaseMatches(release, needle),
  );
  const periods = [...new Set(items.map((release) => release.period))];
  const latest = data.items[0]?.period;
  if (!periods.length) return html`<div class="ops-empty">${icon('search')}Ничего не нашлось. Попробуй другое название или месяц</div>`;
  return html`${periods.map((period) => {
    const releases = items.filter((release) => release.period === period);
    const expanded = narrowed || open.has(period) || (period === latest && !open.has(`-${period}`)) || releases.some((release) => release.id === openId);
    return html`<button type="button" class="ops-group-head release-group" data-release-month="${period}" aria-expanded="${String(expanded)}">
        ${icon('chevron-down')}${capital(periodLabel(period))}<span class="ops-count">${releases.length}</span></button>
      ${expanded
        ? html`<div class="${classes('ops-table', narrow ? 'cols-releases-narrow' : 'cols-releases')}">
        <div class="ops-tr ops-thead"><span></span><span>Студия</span>
          ${narrow ? '' : html`<span>Пост в канале</span><span class="right">Моделей</span><span class="right">Опубликован</span>`}</div>
        ${releases.map(
          (release) => html`<div class="${classes('ops-tr clickable middle', release.id === openId && 'is-selected')}" data-open-id="${release.id}">
            ${releaseThumb(release)}
            <div class="ops-cell"><div class="strong ops-ellipsis">${release.studio}</div>
              ${release.pack ? html`<div class="ops-sub ops-ellipsis">${release.pack}</div>` : ''}</div>
            ${narrow
              ? ''
              : html`<span>${release.postStale
                    ? html`<span class="ops-status warn">${icon('circle-alert')}прежняя обложка</span>`
                    : release.postUrl
                      ? html`<span class="t3">${release.tier === 'plus' ? 'в расширенном' : 'есть'}</span>`
                      : html`<span class="t3">нет</span>`}</span>
                  <span class="num right">${release.models}</span>
                  <span class="num right t3">${clock(release.publishedAt)}</span>`}
          </div>`,
        )}
      </div>`
        : ''}`;
  })}`;
}

/** Сетка кадров с номерами выбора. picked — имена файлов в порядке нажатий. */
function frameGrid({ items, picked }) {
  return html`<div class="preview-grid">
    ${items.map((item) => {
      const order = picked.indexOf(item.image) + 1;
      const label = item.name ?? 'Кадр релиза';
      return html`<button type="button" class="preview-pick" data-cover-frame="${item.image}" title="${label}" aria-label="${label}"
        aria-pressed="${String(order > 0)}">
        <img src="${mediaSrc(item.image)}" alt="" loading="lazy" />${order && picked.length > 1 ? html`<span class="pick-order num">${order}</span>` : ''}</button>`;
    })}
  </div>`;
}

/**
 * pending — ещё не применённый выбор: { kind: 'file', url } или { kind: 'frames', names, url }.
 * Один кадр становится обложкой как есть, несколько — коллажем; url появляется, когда картинка собрана.
 */
export function releaseDrawer(release, pending) {
  const picked = pending?.kind === 'frames' ? pending.names : [];
  const nextSrc = pending?.url ?? null;
  const currentCover = release.cover
    ? html`<img class="cover-image" src="${mediaSrc(release.cover)}" alt="Обложка «${release.studio}»" />`
    : html`<div class="cover-image empty">${icon('image')}Обложки нет</div>`;
  const hasFrames = release.frames.length + release.previews.length > 0;
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${release.studio}</div>
        <div class="ops-meta">
          <span>${capital(periodLabel(release.period))}</span>
          ${release.pack ? html`<span>${release.pack}</span>` : ''}
          ${release.tier === 'plus' ? html`<span>только в расширенном</span>` : ''}
          ${release.postUrl ? html`<a href="${release.postUrl}" target="_blank" rel="noopener">${release.tier === 'plus' ? 'пост в расширенной группе' : 'пост в канале'}</a>` : html`<span>поста в канале нет</span>`}
        </div>
      </div>
      ${closeButton}
    </div>
    <div class="ops-drawer-body">
      ${release.postStale
        ? html`<div class="ops-line"><span class="ops-status warn">${icon('circle-alert')}${STALE_POST}</span>
            <button class="ops-btn sm" data-action="cover-post">${icon('refresh-cw')}Заменить в посте</button></div>`
        : ''}
      ${pending
        ? html`<div class="cover-compare">
            <figure><figcaption class="section-title">Сейчас</figcaption>${currentCover}</figure>
            <figure><figcaption class="section-title">Станет</figcaption>${nextSrc
              ? html`<img class="cover-image" src="${nextSrc}" alt="Новая обложка" />`
              : html`<div class="ops-skeleton cover-building"></div>`}</figure>
          </div>`
        : currentCover}
      <div class="stack">
        <h3 class="section-title">Подпись</h3>
        <div class="release-caption">
          <div class="ops-field"><label class="ops-label" for="release-studio">Студия</label>
            <label class="ops-input"><input id="release-studio" type="text" value="${release.studio}" maxlength="120" autocomplete="off" /></label></div>
          <div class="ops-field"><label class="ops-label" for="release-pack">Пак</label>
            <label class="ops-input"><input id="release-pack" type="text" value="${release.pack ?? ''}" maxlength="200" placeholder="названия нет" autocomplete="off" /></label></div>
          <button class="ops-btn" data-action="release-rename">${icon('check')}Сохранить подпись</button>
        </div>
        <span class="ops-hint">Поменяется в Логове, в посте канала и в коллекции студии</span>
      </div>
      <div class="stack">
        <h3 class="section-title">Новая обложка</h3>
        <div class="ops-line">
          <label class="ops-btn" for="cover-file">${icon('upload')}Загрузить файлы</label>
          <input class="visually-hidden" id="cover-file" type="file" accept="image/*" multiple />
          <span class="ops-hint">${hasFrames
            ? 'Несколько файлов или кадров ниже соберутся в коллаж. Файлы встанут по порядку имён, кадры — в порядке выбора'
            : 'Несколько файлов соберутся в коллаж по порядку имён'}</span>
        </div>
      </div>
      ${release.frames.length
        ? html`<div class="stack">
            <h3 class="section-title">Кадры релиза · ${release.frames.length}</h3>
            ${frameGrid({ items: release.frames, picked })}
          </div>`
        : ''}
      ${release.previews.length
        ? html`<div class="stack">
            <h3 class="section-title">Превью моделей · ${release.previews.length}</h3>
            ${frameGrid({ items: release.previews, picked })}
          </div>`
        : ''}
    </div>
    ${pending
      ? html`<div class="ops-drawer-foot">
          <button class="ops-btn primary" data-action="cover-apply" ${nextSrc ? '' : raw('disabled')}>${icon('check')}Заменить обложку</button>
          <button class="ops-btn" data-action="cover-cancel">Отмена</button>
          <span class="ops-hint grow">${release.postUrl ? 'Сменится в Логове и в посте канала' : 'Сменится только в Логове: поста в канале нет'}</span>
        </div>`
      : ''}`;
}

// --- журнал ---------------------------------------------------------------

export const JOURNAL_KINDS = [
  ['all', 'Всё'],
  ['applications', 'Заявки'],
  ['sbp', 'СБП'],
  ['roles', 'Роли'],
  ['months', 'Месяцы'],
  ['scrolls', 'Свитки'],
  ['trophies', 'Трофеи'],
  ['releases', 'Релизы'],
  ['sharing', 'Шеринг'],
  ['collections', 'Коллекции'],
  ['access', 'Входы'],
];

export function journalAction(entry) {
  const role = entry.detail.role;
  const labels = {
    'application.approve': 'Одобрил заявку',
    'application.reject': 'Отклонил заявку',
    'sbp.confirm': 'Зачёл перевод СБП',
    'sbp.reject': 'Не зачёл перевод СБП',
    'sbp.already_owned': 'Перевод не зачтён: доступ уже есть',
    'sbp.close': 'Закрыл перевод без сообщения',
    'member.expel': 'Выгнал отовсюду',
    'due.defer': 'Дал отсрочку',
    'due.defer_cancel': 'Снял отсрочку',
    'due.reminders_on': 'Включил напоминания об оплате',
    'due.reminders_off': 'Выключил напоминания об оплате',
    'member.pardon': 'Снял изгнание',
    'role.grant': role === 'banned' ? 'Заблокировал' : 'Выдал роль',
    'role.remove': role === 'banned' ? 'Разблокировал' : 'Снял роль',
    'month.grant': 'Выдал месяц',
    'month.revoke': 'Забрал месяц',
    'month.bind': 'Завёл канал месяца',
    'scroll.grant': 'Выдал свитки',
    'trophy.grant': 'Выдал трофей',
    'release.cover': 'Заменил обложку релиза',
    'release.cover_post': 'Заменил обложку в посте',
    'release.rename': 'Поправил подпись релиза',
    'sharing.mark': 'Пометил доложить',
    'sharing.unmark': 'Снял пометку «доложить»',
    'collection.create': 'Завёл коллекцию',
    'collection.save': 'Поправил коллекцию',
    'collection.build': 'Попросил собрать коллекцию',
    'collection.build_cancel': 'Снял просьбу о сборке',
    'collection.built': 'Собрал коллекцию',
    'collection.guest_add': 'Открыл вход в коллекцию',
    'collection.guest_remove': 'Забрал право войти в коллекцию',
    'collection.fill': 'Поставил месяцы в очередь',
    'collection.fill_cancel': 'Снял месяцы с очереди',
    'collection.filled': 'Доложил месяц в коллекцию',
    'collection.fill_failed': 'Не смог доложить месяц',
    'collection.skip': 'Отметил: релиза не было',
    'collection.skip_cancel': 'Снял пометку «релиза не было»',
    'collection.closure': 'Отметил перерыв студии',
    'collection.closure_cancel': 'Убрал перерыв студии',
    'sharing.source': 'Выбрал источник для пометки',
    'collection.recheck': 'Попросил перепроверить канал коллекции',
    'agent.control': 'Изменил работу агента',
    'agent.rule': 'Изменил очередь агента',
    'release.recheck': 'Попросил перечитать каналы месяца',
    'access.login': 'Вошёл в админку',
  };
  return labels[entry.action] ?? entry.action;
}

export function journalDetail(entry) {
  const detail = entry.detail;
  const month = (period, tier) => `${capital(periodLabel(period))}${tier ? `, ${tierLabel(tier)}` : ''}`;
  switch (entry.action) {
    case 'application.approve':
    case 'application.reject':
      return `заявка №${detail.applicationId}`;
    case 'sbp.confirm':
      return `№${detail.paymentId} · ${detail.collection ? `коллекция «${detail.collection}»` : month(detail.period, detail.tier)}${detail.amount ? ` · ${rub(detail.amount)}` : ''}`;
    case 'sbp.reject':
    case 'sbp.close':
    case 'sbp.already_owned':
      return `№${detail.paymentId} · ${detail.collection ? `коллекция «${detail.collection}»` : month(detail.period, detail.tier)}`;
    case 'due.defer':
      return `по ${periodLabel(detail.until)}`;
    case 'member.expel':
      return `чатов ${detail.chats}`;
    case 'role.grant':
    case 'role.remove':
      return detail.role === 'banned' ? '' : `${ROLE_LABELS[detail.role] ?? detail.role} (${detail.role})`;
    case 'month.grant':
      return `${month(detail.period, detail.tier)} · ключ отправлен`;
    case 'month.revoke':
      return month(detail.period, detail.tier);
    case 'month.bind':
      return `${tierLabel(detail.tier)}, ${detail.chatId}`;
    case 'scroll.grant':
      return `${detail.kind === 'rare' ? 'редкий' : 'простой'} +${detail.amount}, стало ${detail.balance}`;
    case 'trophy.grant':
      return TROPHY_TITLES[detail.key] ?? detail.key;
    case 'sharing.mark':
    case 'sharing.unmark':
      return `${detail.studio} · ${month(detail.period, detail.tier)}`;
    case 'collection.fill':
    case 'collection.fill_cancel':
      return (detail.periods ?? []).map((period) => periodLabel(period)).join(', ');
    case 'collection.filled':
    case 'collection.fill_failed':
      return `${capital(periodLabel(detail.period))}${detail.note ? ` · ${detail.note}` : ''}`;
    case 'release.recheck':
      return capital(periodLabel(detail.period));
    case 'collection.built':
      return `месяцев в очереди: ${detail.months}`;
    case 'collection.closure':
    case 'collection.closure_cancel':
      return detail.to ? `${capital(periodLabel(detail.from))} — ${periodLabel(detail.to)}` : `с ${periodLabel(detail.from)} по сей день`;
    case 'release.rename':
      return `${capital(periodLabel(detail.period))} · ${[detail.before?.studio !== detail.after?.studio ? `${detail.before?.studio} → ${detail.after?.studio}` : '', detail.before?.pack !== detail.after?.pack ? `пак: ${detail.after?.pack ?? 'без названия'}` : ''].filter(Boolean).join(' · ')}`;
    case 'release.cover':
    case 'release.cover_post':
      return `${capital(periodLabel(detail.period))}${{ collage: ' · коллаж из кадров', frame: ' · кадр релиза' }[detail.source] ?? ''}${{ failed: ' · пост остался прежним', none: ' · поста в канале нет' }[detail.post] ?? ''}`;
    default:
      return '';
  }
}

function journalTarget(entry) {
  if (!entry.target) return '';
  if (entry.target.type === 'month') return capital(periodLabel(entry.target.id));
  if (entry.target.type === 'release') return entry.detail.studio ?? `релиз ${entry.target.id}`;
  if (entry.target.type === 'collection') return entry.detail.studio ?? `коллекция ${entry.target.id}`;
  return entry.target.name ?? `id ${entry.target.id}`;
}

export function journalTable(rows, { more = false } = {}) {
  return html`<div class="ops-table cols-journal">
    <div class="ops-tr ops-thead"><span>Когда</span><span>Кто</span><span>Что сделал</span><span>С кем</span><span>Подробности</span></div>
    ${rows.length
      ? rows.map(
          (entry) => html`<div class="${classes('ops-tr', entry.target && 'clickable')}" ${entry.target ? raw(`data-journal-target="${entry.target.type}" data-journal-id="${entry.target.id}"`) : ''}>
            <span class="num t2">${clock(entry.at)}</span>
            <span class="ops-ellipsis">${entry.actorName ?? 'агент'}</span>
            <span class="ops-ellipsis">${journalAction(entry)}</span>
            <span class="ops-ellipsis">${journalTarget(entry)}</span>
            <span class="ops-ellipsis t2">${journalDetail(entry)}</span>
          </div>`,
        )
      : html`<div class="ops-empty">${icon('history')}Записей нет</div>`}
    ${more ? html`<div class="ops-empty inline"><button class="ops-btn ghost" data-action="journal-more">Показать ещё</button></div>` : ''}
  </div>`;
}

const ARCHIVE_JOURNAL_KINDS = new Set(['all', 'releases', 'sharing', 'collections']);

export function journalView(data) {
  const kind = params().get('kind') ?? 'all';
  const kinds = data.council ? JOURNAL_KINDS : JOURNAL_KINDS.filter(([value]) => ARCHIVE_JOURNAL_KINDS.has(value));
  return html`<div class="ops-toolbar">
      <div class="ops-chips" role="group" aria-label="Какие действия показать">
        ${kinds.map(([value, label]) => html`<button type="button" class="ops-chip" data-filter="kind" data-value="${value}" aria-pressed="${String(kind === value)}">${label}</button>`)}
      </div>
    </div>
    ${journalTable(data.items, { more: data.more })}`;
}

// --- вход -----------------------------------------------------------------

export function loginView(state) {
  return html`<div class="login">
    <div class="login-card">
      <div class="ops-brand"><span class="ops-brand-icon">${icon('castle')}</span>Совет логова</div>
      <p>Напиши боту логова <code>/login</code> в личку — он пришлёт ссылку для входа.</p>
      <p class="t2">Ссылка одноразовая и живёт 10 минут. Бот отвечает только совету.</p>
      ${state.error ? html`<span class="ops-status danger">${icon('circle-alert')}${state.error}</span>` : ''}
    </div>
  </div>`;
}
