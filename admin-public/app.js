import {
  classes,
  confirmDialog,
  html,
  icon,
  patch,
  searchSelect,
  themeSwitch,
  whileBusy,
} from './ops.js';
import { ApiError, get, post } from './api.js';
import {
  GRANTABLE_ROLES,
  ROLE_LABELS,
  ROLE_RANK,
  TROPHY_TITLES,
  capital,
  grantChoices,
  params,
  periodLabel,
  plural,
  rub,
  tierLabel,
} from './format.js';
import { buildCover, coverFromFiles } from './cover.js';
import {
  SHARING_SHELL,
  applyMarks,
  chooseSource,
  draftSource,
  loadSharing,
  mountSharing,
  setDrawerView,
  sharing,
  snapshotStatus,
  studioDrawer,
  toggledPeriodFilter,
  toggledSources,
} from './sharing.js';
import {
  collectionDrawer,
  collectionsTable,
  collectionsView,
  fromMonthInput,
} from './collections.js';
import { queueAction, queueDrawer, queueItemPath, queuePath, queueView } from './queue.js';
import { chosenWinners, picks, votingView } from './voting.js';
import { RECHECK_HINT, recheckControl } from './recheck.js';
import { deferText, duesView, switchOnQuestion } from './dues.js';
import { chatDrawer } from './rosters.js';
import {
  applicationDrawer,
  applicationsView,
  deskView,
  journalView,
  loginView,
  memberDrawer,
  membersTable,
  membersView,
  monthDrawer,
  monthsView,
  releaseDrawer,
  releasesTable,
  releasesView,
  sbpDrawer,
  sbpView,
} from './views.js';

const PANEL = 'Совет логова';
const REFRESH_MS = 30_000;

const SECTIONS = [
  {
    title: 'Ждёт решения',
    items: [
      { key: 'desk', label: 'Сводка', icon: 'layout-dashboard' },
      {
        key: 'applications',
        label: 'Заявки',
        icon: 'scroll-text',
        count: (counts) => counts.applications,
        attn: true,
      },
      {
        key: 'sbp',
        label: 'Оплаты СБП',
        icon: 'banknote',
        count: (counts) => counts.sbp,
        attn: true,
      },
    ],
  },
  {
    title: 'Люди',
    items: [
      { key: 'members', label: 'Участники', icon: 'users' },
      { key: 'dues', label: 'Не оплатили', icon: 'wallet' },
    ],
  },
  {
    title: 'Логово',
    items: [
      {
        key: 'months',
        label: 'Месяцы и чаты',
        icon: 'calendar',
        count: (counts) => counts.months,
        attn: true,
      },
      { key: 'releases', label: 'Релизы', icon: 'package', archive: true },
      { key: 'sharing', label: 'Шеринг', icon: 'grid-3x3', archive: true },
      { key: 'collections', label: 'Коллекции', icon: 'archive', archive: true },
      { key: 'queue', label: 'Агент', icon: 'bot', archive: true },
      { key: 'voting', label: 'Голосования', icon: 'chart-column', archive: true, polls: true },
    ],
  },
  { title: 'Совет', items: [{ key: 'journal', label: 'Журнал', icon: 'history', archive: true }] },
];
const ALL_ITEMS = SECTIONS.flatMap((section) => section.items);

// Архивариусу открыты только разделы с пометкой archive. Сервер закрывает остальное сам,
// здесь мы лишь не показываем то, что всё равно не откроется.
const isCouncil = () => state.me?.access === 'council';
// Ведущему опросов без других ролей открыта одна вкладка — «Голосования».
const visible = (item) =>
  isCouncil() || (state.me?.access === 'polls' ? Boolean(item.polls) : Boolean(item.archive));

const shell = document.getElementById('shell');
const nav = document.getElementById('nav');
const header = document.getElementById('header');
const banner = document.getElementById('banner');
const body = document.getElementById('body');
const drawer = document.getElementById('drawer');
const foot = document.getElementById('foot');

const state = {
  me: null,
  counts: { applications: 0, sbp: 0, months: 0 },
  login: null,
  loadedAt: null,
  grant: { period: null, tier: 'regular', scrollKind: 'common', scrollAmount: 1 },
  // Выбранная, но ещё не применённая обложка: { releaseId, kind: 'file', blob, url } или
  // { releaseId, kind: 'frames', names, blob, url } — blob и url появляются, когда картинка из выбранных кадров собрана.
  cover: null,
  // Месяцы на «Релизах», раскрытые или свёрнутые руками (свёрнутый последний — с минусом).
  releaseMonths: new Set(),
};

// --- данные: кэш по адресу запроса --------------------------------------------

// Устаревшие данные остаются на экране, пока не придут свежие: фоновое обновление ничего не мигает.
const cache = new Map();
const stale = new Set();
const inflight = new Map();
const failures = new Map();

function load(path) {
  if (inflight.has(path)) return inflight.get(path);
  const promise = get(path)
    .then((data) => {
      cache.set(path, data);
      stale.delete(path);
      failures.delete(path);
      return data;
    })
    .catch((error) => {
      if (error.status === 401) return showLogin();
      failures.set(path, error);
      return null;
    })
    .finally(() => {
      inflight.delete(path);
      state.loadedAt = new Date();
      render();
    });
  inflight.set(path, promise);
  return promise;
}

/** Данные по адресу: из кэша, а если их нет или они устарели — заодно запрос. */
function read(path) {
  if ((!cache.has(path) || stale.has(path)) && !inflight.has(path) && !failures.has(path))
    load(path);
  return cache.get(path);
}

function invalidate() {
  for (const path of cache.keys()) stale.add(path);
  failures.clear();
}

/** Сбросить совсем — после действия: старое состояние показывать нельзя, оно уже неправда. */
function forget() {
  cache.clear();
  stale.clear();
  failures.clear();
}

const LOST_AFTER = 3;
let missedRefreshes = 0;

async function refreshCounts() {
  // Счётчики — про заявки и оплаты, архивариусу они закрыты.
  if (!isCouncil()) return;
  try {
    state.counts = await get('/api/counts');
    missedRefreshes = 0;
  } catch (error) {
    if (error.status === 401) return showLogin();
    missedRefreshes += 1;
  }
  renderConnection();
}

function renderConnection() {
  const lost = missedRefreshes >= LOST_AFTER;
  const plate = document.getElementById('conn-lost');
  if (!lost) {
    plate?.remove();
    return;
  }
  if (plate) return;
  banner.insertAdjacentHTML(
    'beforebegin',
    String(
      html`<div class="ops-conn-lost" id="conn-lost">
        ${icon('circle-alert')}<span class="grow"
          >Нет связи с сервером, данные от
          ${state.loadedAt?.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) ??
          '—'}</span
        >
        <button class="ops-btn sm" data-action="retry">${icon('refresh-cw')}Повторить</button>
      </div>`,
    ),
  );
}

function listPath(tab) {
  const query = params();
  if (tab === 'desk') return '/api/desk';
  if (tab === 'applications') return `/api/applications?status=${query.get('status') ?? 'pending'}`;
  if (tab === 'sbp') return `/api/sbp?status=${query.get('status') ?? 'pending'}`;
  if (tab === 'members') return '/api/members';
  if (tab === 'dues') return '/api/dues';
  if (tab === 'months') return '/api/months';
  if (tab === 'releases') return '/api/releases';
  if (tab === 'queue') return queuePath();
  if (tab === 'voting') return `/api/voting?period=${query.get('month') ?? state.me.period}`;
  if (tab === 'collections') return '/api/collections';
  if (tab === 'journal') {
    const kind = query.get('kind');
    return `/api/journal${kind && kind !== 'all' ? `?kind=${kind}` : ''}`;
  }
  return null;
}

function drawerPath(tab, id) {
  if (tab === 'applications') return `/api/application?id=${id}`;
  if (tab === 'sbp') return `/api/sbp/item?id=${id}`;
  if (tab === 'members') return `/api/member?id=${id}`;
  if (tab === 'releases') return `/api/release?id=${id}`;
  if (tab === 'collections') return `/api/collection?id=${id}`;
  if (tab === 'queue') return queueItemPath(id);
  return null;
}

// --- навигация ----------------------------------------------------------------

function navigate(changes, { replace = false } = {}) {
  const next = params();
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined) next.delete(key);
    else next.set(key, String(value));
  }
  const url = `?${next}`;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
  render();
}

function currentTab() {
  const tab = params().get('tab');
  if (ALL_ITEMS.some((item) => item.key === tab && visible(item))) return tab;
  if (state.me?.access === 'polls') return 'voting';
  return isCouncil() ? 'desk' : 'releases';
}

// --- отрисовка ----------------------------------------------------------------

const skeleton = html`<div class="ops-loading">
  <div class="ops-skeleton title"></div>
  <div class="ops-skeleton"></div>
  <div class="ops-skeleton"></div>
  <div class="ops-skeleton"></div>
</div>`;

function errorBlock(error) {
  return html`<div class="ops-error">
    ${icon('circle-alert')}
    <div>${error.message}</div>
    <button class="ops-btn" data-action="retry">${icon('refresh-cw')}Повторить</button>
  </div>`;
}

function renderNav(tab) {
  patch(
    nav,
    html`${SECTIONS.map((section) => ({ ...section, items: section.items.filter(visible) }))
      .filter((section) => section.items.length)
      .map(
        (section) =>
          html`<div class="ops-nav">
            <div class="ops-nav-title">${section.title}</div>
            ${section.items.map((item) => {
              const count = item.count?.(state.counts) ?? 0;
              return html`<a
                class="ops-nav-item"
                href="?tab=${item.key}"
                data-tab="${item.key}"
                aria-current="${item.key === tab ? 'page' : 'false'}"
              >
                ${icon(item.icon)}<span class="ops-nav-label">${item.label}</span>
                ${count
                  ? html`<span class="${classes('ops-nav-count', item.attn && 'attn')}"
                      >${count}</span
                    >`
                  : ''}
              </a>`;
            })}
          </div>`,
      )}`,
  );
}

function renderHeader(tab) {
  const item = ALL_ITEMS.find((entry) => entry.key === tab);
  const updated = state.loadedAt
    ? state.loadedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : null;
  patch(
    header,
    html`<h1>${item.label}</h1>
      <div class="spacer"></div>
      ${tab === 'sharing'
        ? snapshotStatus()
        : updated
          ? html`<div class="ops-last">${icon('clock')}обновлено в ${updated}</div>`
          : ''}
      <button
        class="ops-btn ghost icon"
        data-action="refresh"
        title="Обновить"
        aria-label="Обновить"
      >
        ${icon('refresh-cw')}
      </button>`,
  );
  const waiting = state.counts.applications + state.counts.sbp;
  const lost = missedRefreshes >= LOST_AFTER ? '⚠ Нет связи · ' : '';
  document.title = `${lost}${waiting ? `(${waiting}) ` : ''}${item.label} · ${PANEL}`;
}

function renderFoot() {
  patch(
    foot,
    html`<div class="whoami">
        <span class="ops-ellipsis">${state.me.name}</span>
        <button class="ops-btn ghost icon sm" data-action="logout" title="Выйти" aria-label="Выйти">
          ${icon('log-out')}
        </button>
      </div>
      ${themeSwitch()}`,
  );
}

let renderedBodyKey = null;

function bodyMarkup(tab, data) {
  if (tab === 'desk') return deskView(data);
  if (tab === 'applications') return applicationsView(data);
  if (tab === 'sbp') return sbpView(data);
  if (tab === 'members') return membersView();
  if (tab === 'dues') return duesView(data);
  if (tab === 'months') return monthsView(data);
  if (tab === 'releases') return releasesView(data);
  if (tab === 'queue') return queueView(data, { council: isCouncil() });
  if (tab === 'voting')
    return votingView(data, {
      runsPolls: Boolean(state.me.runsPolls),
      view: params().get('view') === 'core' ? 'core' : 'voting',
    });
  if (tab === 'collections') return collectionsView(data);
  if (tab === 'journal')
    return journalView({
      items: data.items,
      more: data.items.length >= 100 && !data.exhausted,
      council: isCouncil(),
    });
  return '';
}

/**
 * Шеринг живёт мимо общего кэша: снимок весит мегабайты и меняется раз в неделю,
 * перезапрашивать его каждые полминуты вместе с остальным незачем.
 */
function renderSharing() {
  renderedBodyKey = null;
  if (sharing.status === 'idle') {
    loadSharing()
      .catch(() => showLogin())
      .finally(() => {
        state.loadedAt = new Date();
        render();
      });
  }
  if (sharing.status === 'missing') {
    patch(
      body,
      html`<div class="ops-empty">
        ${icon('grid-3x3')}Снимка шеринга ещё нет: его кладёт пайплайн после обновления каталога
      </div>`,
    );
    return null;
  }
  if (sharing.status === 'error') {
    patch(body, errorBlock(sharing.error));
    return null;
  }
  if (!sharing.data) {
    patch(body, skeleton);
    return null;
  }
  patch(body, SHARING_SHELL);
  mountSharing({ selected: params().get('id'), month: params().get('month') });
  return sharing.data;
}

function renderBody(tab) {
  if (tab === 'sharing') return renderSharing();
  // Голосованию нужен снимок шеринга для сверки имён: догружаем его и перерисовываем.
  if (tab === 'voting' && sharing.status === 'idle')
    loadSharing()
      .catch(() => undefined)
      .finally(() => {
        renderedBodyKey = null;
        render();
      });
  const path = listPath(tab);
  const data = read(path);
  const failure = failures.get(path);
  if (!data) {
    patch(body, failure ? errorBlock(failure) : skeleton);
    renderedBodyKey = null;
    return null;
  }
  // Список участников рисуется отдельно от панели поиска, иначе поле теряет фокус на каждой букве.
  const query = params();
  // У коллекций и релизов то же самое: в панели живут поиск и выбор.
  const ownSearch = tab === 'collections' || tab === 'releases';
  const ownTable = tab === 'members' || ownSearch;
  const key = `${tab}|${path}|${ownSearch ? '' : query.get('filter')}|${ownTable ? '' : query.get('id')}|${ownSearch ? '' : JSON.stringify(data).length}`;
  if (key !== renderedBodyKey || !ownTable) patch(body, bodyMarkup(tab, data));
  renderedBodyKey = key;
  if (tab === 'members') patch(document.getElementById('members-table'), membersTable(data));
  if (tab === 'releases' && data.items.length) {
    patch(document.getElementById('releases-table'), releasesTable(data, state.releaseMonths));
    mountReleaseMonth(data);
    const recheckPeriod = query.get('month') || data.items[0].period;
    patch(
      body.querySelector('[data-slot="release-recheck"]'),
      recheckControl({
        recheck: (data.rechecks ?? []).find((recheck) => recheck.subject === recheckPeriod) ?? null,
        action: 'recheck-releases',
        label: `Перечитать: ${periodLabel(recheckPeriod)}`,
      }),
    );
    for (const button of body.querySelectorAll('[data-release-tier]'))
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.releaseTier === (query.get('tier') ?? 'all')),
      );
  }
  if (tab === 'collections') {
    patch(document.getElementById('collections-table'), collectionsTable(data));
    for (const chip of body.querySelectorAll('[data-filter="filter"]'))
      chip.setAttribute(
        'aria-pressed',
        String(chip.dataset.value === (query.get('filter') ?? 'all')),
      );
  }
  return data;
}

function drawerMarkup(tab, id, listData) {
  if (tab === 'months') {
    // Чат вне месяцев (главный зал и прочие) открывается по своему id, месяц — по периоду.
    if (id.startsWith('-')) {
      const chat = read(`/api/roster?id=${id}`);
      return {
        wide: true,
        markup: chat ? chatDrawer(chat) : html`<div class="ops-drawer-body">${skeleton}</div>`,
      };
    }
    const month = listData?.items.find((entry) => entry.period === id);
    if (!month) return null;
    // Состав читаем только у открытой вкладки: в канале месяца сотни человек.
    const tier = params().get('sub');
    const chatId = tier === 'regular' || tier === 'plus' ? month[tier].chatId : null;
    const known = chatId ? listData.rosters?.[chatId] : null;
    const roster = known ? read(`/api/roster?id=${chatId}`) : null;
    return {
      wide: true,
      markup: monthDrawer(month, {
        titles: listData.titles,
        rosters: listData.rosters ?? {},
        roster,
        loading: Boolean(known) && !roster,
      }),
    };
  }
  if (tab === 'sharing') {
    const markup = studioDrawer({
      name: id,
      month: params().get('month'),
      releases: read('/api/releases')?.items,
    });
    return markup ? { wide: true, markup } : null;
  }
  const path = drawerPath(tab, id);
  if (!path) return null;
  const data = read(path);
  const failure = failures.get(path);
  if (!data) {
    if (failure)
      return {
        wide: false,
        markup: html`<div class="ops-drawer-head">
            <div class="grow"></div>
            <button class="ops-btn ghost icon" data-close aria-label="Закрыть">${icon('x')}</button>
          </div>
          ${errorBlock(failure)}`,
      };
    return {
      wide: tab !== 'applications',
      markup: html`<div class="ops-drawer-body">${skeleton}</div>`,
    };
  }
  if (tab === 'queue') {
    const rules = cache.get('/api/queue')?.control.rules ?? [];
    return {
      wide: true,
      markup: queueDrawer(data, {
        id,
        council: isCouncil(),
        rule: rules.find((entry) => `${entry.period}|${entry.studio}` === id)?.rule ?? null,
      }),
    };
  }
  if (tab === 'releases') return { wide: true, markup: releaseDrawer(data, state.cover) };
  if (tab === 'collections')
    return { wide: true, markup: collectionDrawer(data, { council: isCouncil() }) };
  if (tab === 'applications') return { wide: false, markup: applicationDrawer(data) };
  if (tab === 'sbp') return { wide: true, markup: sbpDrawer(data) };
  if (tab === 'members') {
    const grantChoice = pickGrantChoice(data);
    const sub = params().get('sub');
    const journalPath = `/api/journal?member=${id}`;
    if (sub === 'journal') read(journalPath);
    return {
      wide: true,
      markup: memberDrawer(data, {
        period: state.me.period,
        myId: state.me.id,
        myRoles: state.me.roles,
        grant: state.grant,
        grantChoice,
        journal: cache.get(journalPath)?.items,
      }),
    };
  }
  return null;
}

// Выбор в «Выдать месяц» общий для всех карточек, поэтому у каждого человека его
// поправляем: открытый целиком месяц не предлагаем, а где есть обычный — сразу расширенный.
function pickGrantChoice(member) {
  const choices = grantChoices(state.me.period, member.months);
  const chosen =
    choices.find((choice) => choice.period === state.grant.period) ??
    choices.find((choice) => choice.period === state.me.period) ??
    choices.find((choice) => choice.period < state.me.period) ??
    choices[0] ??
    null;
  state.grant.period = chosen?.period ?? null;
  if (chosen?.plusOnly) state.grant.tier = 'plus';
  return chosen;
}

function renderDrawer(tab, listData) {
  const id = params().get('id');
  const opened = id ? drawerMarkup(tab, id, listData) : null;
  drawer.hidden = !opened;
  shell.classList.toggle('has-drawer', Boolean(opened) && !opened.wide);
  shell.classList.toggle('has-drawer-wide', Boolean(opened?.wide));
  if (!opened) {
    drawer.innerHTML = '';
    delete drawer.dataset.shown;
    delete drawer.dataset.shownId;
    return;
  }
  const markup = String(opened.markup);
  if (drawer.dataset.shown === markup) return;
  // Перерисовка той же карточки (выбрали превью, сменили вкладку) не должна сбрасывать прокрутку.
  const scrolled =
    drawer.dataset.shownId === id ? (drawer.querySelector('.ops-drawer-body')?.scrollTop ?? 0) : 0;
  drawer.innerHTML = markup;
  drawer.dataset.shown = markup;
  drawer.dataset.shownId = id;
  const drawerBody = drawer.querySelector('.ops-drawer-body');
  if (drawerBody) drawerBody.scrollTop = scrolled;
  if (tab === 'sharing')
    drawer.querySelector('.share-mrow.is-selected')?.scrollIntoView({ block: 'center' });
  mountSelects(tab, id);
}

function dropCover() {
  if (state.cover?.url) URL.revokeObjectURL(state.cover.url);
  state.cover = null;
}

function render() {
  if (!state.me) return;
  const tab = currentTab();
  if (state.cover && (tab !== 'releases' || String(state.cover.releaseId) !== params().get('id')))
    dropCover();
  renderNav(tab);
  renderHeader(tab);
  const listData = renderBody(tab);
  renderDrawer(tab, listData);
}

/** Выбор месяца на «Релизах»: ставится один раз, дальше живёт сам, как поле поиска. */
function mountReleaseMonth(data) {
  const slot = body.querySelector('[data-slot="release-month"]');
  if (!slot || slot.childElementCount) return;
  const periods = [...new Set(data.items.map((release) => release.period))];
  slot.append(
    searchSelect({
      options: [
        { value: '', label: 'Все месяцы' },
        ...periods.map((period) => ({
          value: period,
          label: capital(periodLabel(period)),
          hint: `релизов ${data.items.filter((release) => release.period === period).length}`,
        })),
      ],
      value: params().get('month') ?? '',
      placeholder: 'Месяц',
      onChange: (period) => navigate({ month: period || null }, { replace: true }),
    }),
  );
}

// --- выпадающие списки в карточке участника ------------------------------------

/** Впустить в коллекцию: выбор из участников логова, кроме тех, кому вход уже открыт. */
async function mountGuestSelect(id) {
  const slot = drawer.querySelector('[data-slot="guest-select"]');
  const collection = cache.get(drawerPath('collections', id));
  if (!slot || !collection) return;
  const members = cache.get('/api/members') ?? (await load('/api/members'));
  if (!members || !slot.isConnected || slot.childElementCount) return;
  const inside = new Set(collection.guests.map((guest) => guest.userId));
  slot.append(
    searchSelect({
      options: members.items
        .filter((member) => !inside.has(member.id))
        .map((member) => ({
          value: member.id,
          label: member.name,
          hint: [member.username ? `@${member.username}` : null, `id ${member.id}`]
            .filter(Boolean)
            .join(' · '),
        })),
      value: null,
      placeholder: 'Найти участника: имя, @юзернейм или id',
      onChange: (userId) =>
        mutate(
          null,
          '/api/collection/guest',
          { id: Number(id), userId, on: true },
          'Вход открыт: ключ человек возьмёт в мини-апке',
        ),
    }),
  );
}

function mountSelects(tab, id) {
  if (tab === 'collections') return void mountGuestSelect(id);
  if (tab !== 'members') return;
  const member = cache.get(drawerPath(tab, id));
  if (!member) return;
  const roleSlot = drawer.querySelector('[data-slot="role-select"]');
  if (roleSlot) {
    const myRank = Math.max(0, ...state.me.roles.map((role) => ROLE_RANK[role] ?? 0));
    const options = GRANTABLE_ROLES.filter(
      (role) => (ROLE_RANK[role] ?? 0) < myRank && !member.roles.includes(role),
    ).map((role) => ({
      value: role,
      label: ROLE_LABELS[role] ?? role,
      hint: role,
    }));
    roleSlot.append(
      searchSelect({
        options,
        value: null,
        placeholder: 'Найти роль',
        onChange: (role) =>
          mutate(
            null,
            '/api/member/role',
            { id: member.id, role, grant: true },
            `Роль «${ROLE_LABELS[role] ?? role}» выдана`,
          ),
      }),
    );
  }
  const periodSlot = drawer.querySelector('[data-slot="period-select"]');
  if (periodSlot) {
    periodSlot.append(
      searchSelect({
        options: grantChoices(state.me.period, member.months).map((choice) => ({
          value: choice.period,
          label: capital(periodLabel(choice.period)),
          hint: choice.plusOnly ? 'нет расширенного' : undefined,
        })),
        value: state.grant.period,
        placeholder: 'Найти месяц',
        onChange: (period) => {
          state.grant.period = period;
          state.grant.tier = grantChoices(state.me.period, member.months).find(
            (choice) => choice.period === period,
          )?.plusOnly
            ? 'plus'
            : 'regular';
          render();
        },
      }),
    );
  }
}

// --- действия -------------------------------------------------------------------

function toast(text, level = 'ok') {
  patch(
    banner,
    html`<div class="${classes('banner', level)}">
      ${icon(level === 'ok' ? 'circle-check' : 'circle-alert')}<span class="grow">${text}</span>
      <button class="ops-btn ghost icon sm" data-action="banner-close" aria-label="Скрыть">
        ${icon('x')}
      </button>
    </div>`,
  );
  clearTimeout(toast.timer);
  if (level === 'ok') toast.timer = setTimeout(() => patch(banner, ''), 4000);
}

/** Более ранние события дописываем к показанным: фоновое обновление вернёт ленту к началу. */
async function loadOlderFeed(button) {
  const path = queuePath();
  button.disabled = true;
  const older = await get(`${path}&before=${encodeURIComponent(button.dataset.queueOlder)}`).catch(() => null);
  if (!older) {
    button.disabled = false;
    return toast('Не удалось загрузить ленту', 'danger');
  }
  cache.set(path, { items: [...cache.get(path).items, ...older.items], more: older.more });
  render();
}

async function mutate(control, path, payload, doneText) {
  const run = async () => {
    try {
      const result = await post(path, payload);
      forget();
      await refreshCounts();
      const done = typeof doneText === 'function' ? doneText(result) : doneText;
      if (typeof done === 'string') toast(done);
      else toast(done.text, done.level);
    } catch (error) {
      if (error.status === 401) return showLogin();
      // Кто-то решил раньше — данные устарели, перечитываем их в любом случае.
      if (error.status === 409) forget();
      toast(error.message, 'danger');
    }
    render();
  };
  if (control) await whileBusy(control, run);
  else await run();
}

const saveCollection = (control, changes, doneText) =>
  mutate(control, '/api/collection/save', { id: Number(params().get('id')), ...changes }, doneText);

const expelText = (name, inChats) =>
  `Выгнать ${name} из всех чатов логова? ${inChats ? `Сейчас он состоит в ${inChats}.` : 'Сейчас он ни в одном не состоит, но войти уже не сможет.'} Бот перестанет ему отвечать. Где бот сам админ, человек вылетит сразу, остальные чаты закроет Гоблин Шеф в течение часа.`;
const expelDone = (state) =>
  `Выгнан. Закрыто чатов: ${state.done} из ${state.total}, остальные закроет Гоблин Шеф в течение часа`;

async function switchReminders(button) {
  const on = button.getAttribute('aria-checked') !== 'true';
  if (on) {
    const text = switchOnQuestion(Number(button.dataset.dueNow));
    if (!(await confirmDialog({ text, confirmLabel: 'Включить', cancelLabel: 'Отмена' }))) return;
  }
  await mutate(
    button,
    '/api/dues/reminders',
    { on },
    on ? 'Напоминания включены' : 'Напоминания выключены',
  );
}

function deferDue(button) {
  const until = button.getAttribute('aria-pressed') === 'true' ? null : button.dataset.until;
  return mutate(
    button,
    '/api/dues/defer',
    { id: Number(button.dataset.dueDefer), until },
    until ? deferText(until) : 'Отсрочка снята',
  );
}

const openMember = () => cache.get(drawerPath('members', params().get('id')));
const openItem = (tab) => cache.get(drawerPath(tab, params().get('id')));

/** Поставить или снять пометку «доложить» у месяца открытой студии. */
async function toggleShareMark(button) {
  const on = button.getAttribute('aria-pressed') !== 'true';
  const tier = button.dataset.shareMark;
  const period = button.dataset.sharePeriod;
  const where = { plus: 'в расширенный', collection: 'в коллекцию студии' }[tier] ?? 'в обычный';
  await whileBusy(button, async () => {
    try {
      const studio = params().get('id');
      const reply = await post('/api/sharing/mark', {
        studio,
        period,
        tier,
        on,
        ...(on ? { source: draftSource({ studio, period }) } : {}),
      });
      applyMarks(reply.items);
      // Пометка сразу видна в очереди агента — старый снимок очереди выбрасываем.
      forget();
      toast(on ? `Помечено: доложить ${where}, ${periodLabel(period)}` : 'Пометка снята');
    } catch (error) {
      if (error.status === 401) return showLogin();
      if (error.status === 409) applyMarks((await get('/api/sharing/marks')).items);
      toast(error.message, 'danger');
    }
  });
  render();
}

/** Выбрать, откуда брать архив месяца. С открытой пометкой выбор сразу уходит агенту. */
async function pickShareSource(button) {
  const studio = params().get('id');
  const period = button.dataset.sharePeriod;
  const source = button.dataset.shareSrc || null;
  if (!chooseSource({ studio, period, source })) return render();
  await whileBusy(button, async () => {
    try {
      const reply = await post('/api/sharing/mark/source', { studio, period, source });
      applyMarks(reply.items);
      forget();
      toast(
        source
          ? `Агент возьмёт архив из ${button.querySelector('.share-source')?.textContent.trim()}`
          : 'Агент возьмёт самый полный архив',
      );
    } catch (error) {
      if (error.status === 401) return showLogin();
      if (error.status === 409) applyMarks((await get('/api/sharing/marks')).items);
      toast(error.message, 'danger');
    }
  });
  render();
}

async function runAction(button) {
  const action = button.dataset.action;
  if (action === 'retry' || action === 'refresh') {
    if (currentTab() === 'sharing') {
      sharing.status = sharing.data ? 'ready' : 'idle';
      await whileBusy(button, () => loadSharing({ force: true }).catch(() => showLogin()));
    }
    forget();
    await refreshCounts();
    render();
    return;
  }
  if (action === 'banner-close') return patch(banner, '');
  if (action === 'logout') {
    await post('/api/logout').catch(() => null);
    return showLogin();
  }
  if (action === 'journal-more') return loadMoreJournal(button);

  if (action === 'collection-create') {
    const input = document.getElementById('collection-new');
    const studio = input.value.trim();
    if (studio.length < 2) return input.focus();
    return mutate(button, '/api/collection/create', { studio }, (created) => {
      input.value = '';
      navigate({ id: created.id, filter: null, q: null });
      return 'Коллекция заведена: канала у неё пока нет';
    });
  }
  if (action === 'collection-build' || action === 'collection-build-cancel') {
    const on = action === 'collection-build';
    const item = openItem('collections');
    if (
      on &&
      !(await confirmDialog({
        text: `Собрать коллекцию «${item.studio}» агентом? Он заведёт новый канал и скопирует туда релизы студии из логова.`,
        confirmLabel: 'Собрать',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(
      button,
      '/api/collection/build',
      { id: item.id, on },
      on ? 'Сборка в очереди: агент возьмёт её в ближайший час' : 'Просьба о сборке снята',
    );
  }
  if (action === 'recheck-releases') {
    const period = params().get('month') || cache.get('/api/releases')?.items[0]?.period;
    if (period) return mutate(button, '/api/recheck', { kind: 'releases', period }, RECHECK_HINT);
    return;
  }
  if (action === 'recheck-collection')
    return mutate(
      button,
      '/api/recheck',
      { kind: 'collection', id: openItem('collections').id },
      RECHECK_HINT,
    );
  if (action === 'collection-fill-all') {
    const item = openItem('collections');
    const periods = item.months
      .filter(
        (month) =>
          month.lair &&
          !month.late &&
          !month.packs.length &&
          (!month.fill || month.fill.status === 'failed'),
      )
      .map((month) => month.period);
    return mutate(
      button,
      '/api/collection/fill',
      { id: item.id, periods, on: true },
      `В очереди на копирование: ${periods.length}`,
    );
  }

  if (action === 'application-approve' || action === 'application-reject') {
    const item = openItem('applications');
    const approve = action === 'application-approve';
    if (
      !approve &&
      !(await confirmDialog({
        text: `Отклонить заявку ${item.person.name}? Бот сразу ответит отказом.`,
        confirmLabel: 'Отклонить',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(
      button,
      '/api/application/decide',
      { id: item.id, verdict: approve ? 'approve' : 'reject' },
      approve ? 'Заявка одобрена, человеку ушло приглашение' : 'Заявка отклонена',
    );
  }
  if (action === 'sbp-close') {
    const item = openItem('sbp');
    const text = item.collection
      ? `Закрыть перевод №${item.id} от ${item.person.name} без сообщения? Человеку ничего не придёт, вход в коллекцию «${item.collection}» сам не откроется — если проводишь руками, впусти его в карточке коллекции.`
      : `Закрыть перевод №${item.id} от ${item.person.name} без сообщения? Человеку ничего не придёт, ${periodLabel(item.period)} сам не откроется — если проводишь руками, выдай месяц в карточке.`;
    if (!(await confirmDialog({ text, confirmLabel: 'Закрыть', cancelLabel: 'Отмена' }))) return;
    return mutate(
      button,
      '/api/sbp/decide',
      { id: item.id, verdict: 'close' },
      'Перевод закрыт, человеку ничего не ушло',
    );
  }
  if (action === 'sbp-confirm' || action === 'sbp-reject') {
    const item = openItem('sbp');
    const confirmIt = action === 'sbp-confirm';
    const text = confirmIt
      ? `Зачесть ${item.amount ? rub(item.amount) : 'перевод'} от ${item.person.name}? ${item.collection ? `Откроется вход в коллекцию «${item.collection}», ключ уйдёт` : `Откроется ${periodLabel(item.period)} (${tierLabel(item.tier)}), ключи уйдут`} в личку.`
      : `Не зачитывать перевод ${item.person.name}? Бот попросит проверить сумму и прислать новый скрин.`;
    if (
      !(await confirmDialog({
        text,
        confirmLabel: confirmIt ? 'Зачесть' : 'Не зачитывать',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(
      button,
      '/api/sbp/decide',
      { id: item.id, verdict: confirmIt ? 'confirm' : 'reject' },
      (result) =>
        result.alreadyOwned
          ? item.collection
            ? 'Вход в коллекцию у человека уже есть — перевод не зачтён, верни его руками'
            : 'Месяц уже оплачен звёздами — перевод не зачтён, верни его руками'
          : confirmIt
            ? 'Перевод зачтён, ключи отправлены'
            : 'Перевод не зачтён',
    );
  }

  if (action === 'cover-cancel') {
    dropCover();
    return render();
  }
  if (action === 'cover-apply') {
    const cover = state.cover;
    if (!cover) return;
    const done = (result) => {
      dropCover();
      return coverOutcome(result, {
        replaced: 'Обложка заменена в Логове и в посте канала',
        none: 'Обложка заменена в Логове. Поста в канале у релиза нет',
      });
    };
    if (!cover.blob) return;
    const source = cover.kind === 'file' ? 'upload' : cover.names.length > 1 ? 'collage' : 'frame';
    return mutate(
      button,
      `/api/release/cover?id=${cover.releaseId}&source=${source}`,
      cover.blob,
      done,
    );
  }
  if (action === 'closure-add') {
    const from = fromMonthInput(document.getElementById('closure-from')?.value);
    const to = fromMonthInput(document.getElementById('closure-to')?.value);
    if (!from) return toast('Укажи месяц, с которого студия закрыта', 'danger');
    if (to && to < from) return toast('Конец перерыва раньше начала', 'danger');
    return mutate(
      button,
      '/api/collection/closure',
      { id: Number(params().get('id')), from, to },
      to
        ? `Перерыв добавлен: ${periodLabel(from)} — ${periodLabel(to)}`
        : `Студия закрыта с ${periodLabel(from)} по сей день`,
    );
  }
  if (action === 'release-rename') {
    const studio = document.getElementById('release-studio')?.value.trim() ?? '';
    const pack = document.getElementById('release-pack')?.value.trim() ?? '';
    if (!studio) return toast('Имя студии не может быть пустым', 'danger');
    return mutate(
      button,
      '/api/release/rename',
      { id: Number(params().get('id')), studio, pack: pack || null },
      renameOutcome,
    );
  }
  if (action === 'cover-post') {
    return mutate(button, '/api/release/cover/post', { id: Number(params().get('id')) }, (result) =>
      coverOutcome(result, { replaced: 'Обложка в посте канала заменена' }),
    );
  }

  const member = openMember();
  if (!member) return;
  if (action === 'role-remove') {
    const role = button.dataset.role;
    return mutate(
      button,
      '/api/member/role',
      { id: member.id, role, grant: false },
      `Роль «${ROLE_LABELS[role] ?? role}» снята`,
    );
  }
  if (action === 'ban') {
    if (
      !(await confirmDialog({
        text: `Заблокировать ${member.name}? Бот перестанет ему отвечать, ключи выдаваться не будут.`,
        confirmLabel: 'Заблокировать',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(
      button,
      '/api/member/role',
      { id: member.id, role: 'banned', grant: true },
      'Заблокирован',
    );
  }
  if (action === 'expel') {
    if (
      !(await confirmDialog({
        text: expelText(member.name, (member.chats ?? []).length),
        confirmLabel: 'Выгнать отовсюду',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(button, '/api/member/expel', { id: member.id }, expelDone);
  }
  if (action === 'pardon') {
    const text = `Снять изгнание с ${member.name}? Запреты в чатах снимутся, бот снова начнёт отвечать. В чаты он сам не вернётся: ключи ему нужны заново.`;
    if (!(await confirmDialog({ text, confirmLabel: 'Снять изгнание', cancelLabel: 'Отмена' })))
      return;
    return mutate(
      button,
      '/api/member/pardon',
      { id: member.id },
      'Изгнание снято. Запреты в чатах Гоблин Шеф снимет в течение часа',
    );
  }
  if (action === 'unban')
    return mutate(
      button,
      '/api/member/role',
      { id: member.id, role: 'banned', grant: false },
      'Разблокирован',
    );
  if (action === 'collection-revoke') {
    const text = `Забрать у ${member.name} вход в коллекцию «${button.dataset.studio}»? Новый ключ он взять не сможет. Если он уже в канале, из канала это его не уберёт.`;
    if (!(await confirmDialog({ text, confirmLabel: 'Забрать', cancelLabel: 'Отмена' }))) return;
    return mutate(
      button,
      '/api/collection/guest',
      { id: Number(button.dataset.collection), userId: member.id, on: false },
      'Вход в коллекцию забран',
    );
  }
  if (action === 'month-revoke') {
    const { period, tier } = button.dataset;
    if (
      !(await confirmDialog({
        text: `Забрать ${periodLabel(period)} (${tierLabel(tier)}) у ${member.name}? Из канала это человека не удалит.`,
        confirmLabel: 'Забрать',
        cancelLabel: 'Отмена',
      }))
    )
      return;
    return mutate(
      button,
      '/api/member/month',
      { id: member.id, period, tier, grant: false },
      'Месяц забран',
    );
  }
  if (action === 'month-grant') {
    const period = state.grant.period;
    if (!period) return;
    return mutate(
      button,
      '/api/member/month',
      { id: member.id, period, tier: state.grant.tier, grant: true },
      `${capital(periodLabel(period))} выдан, ключ отправлен`,
    );
  }
  if (action === 'scroll-grant') {
    const amount = Number(state.grant.scrollAmount);
    return mutate(
      button,
      '/api/member/scroll',
      { id: member.id, kind: state.grant.scrollKind, amount },
      (result) => `Свитки выданы, теперь ${result.balance}`,
    );
  }
  if (action === 'trophy') {
    const key = button.dataset.key;
    return mutate(
      button,
      '/api/member/trophy',
      { id: member.id, key },
      `Трофей «${TROPHY_TITLES[key]}» выдан`,
    );
  }
}

/** Хвост сообщения про посты коллекций: где поправлено и где не вышло. */
function collectionsTail(collections) {
  if (!collections) return { text: '', failed: false };
  const parts = [];
  if (collections.replaced)
    parts.push(collections.replaced > 1 ? `в коллекциях (${collections.replaced})` : 'в коллекции');
  const failed = collections.failed.map(
    (item) => `в коллекции «${item.title}» не вышло: ${item.reason}`,
  );
  return {
    text: [parts.length ? `Также ${parts.join(', ')}.` : '', ...failed].filter(Boolean).join(' '),
    failed: failed.length > 0,
  };
}

function coverOutcome(result, texts) {
  const tail = collectionsTail(result.collections);
  if (result.post === 'failed')
    return {
      text: `В Логове обложка новая, пост в канале остался прежним: ${result.reason}. ${tail.text}`.trim(),
      level: 'danger',
    };
  const base = texts[result.post];
  return tail.text
    ? { text: `${base}. ${tail.text}`, level: tail.failed ? 'warning' : undefined }
    : base;
}

function renameOutcome(result) {
  const tail = collectionsTail(result.collections);
  const base = {
    replaced: 'Подпись поправлена в Логове и в посте канала',
    none: 'Подпись поправлена в Логове. Поста в канале у релиза нет',
    failed: `В Логове подпись новая, пост в канале остался прежним: ${result.reason}`,
  }[result.post];
  const text = tail.text ? `${base}. ${tail.text}` : base;
  return result.post === 'failed' || tail.failed
    ? { text, level: result.post === 'failed' ? 'danger' : 'warning' }
    : text;
}

/** Нажатие на кадр: добавить в выбор или убрать. Один кадр идёт обложкой как есть, из нескольких собирается коллаж. */
async function toggleFrame(name) {
  const releaseId = Number(params().get('id'));
  const chosen = state.cover?.kind === 'frames' ? state.cover.names : [];
  const names = chosen.includes(name)
    ? chosen.filter((entry) => entry !== name)
    : [...chosen, name];
  dropCover();
  if (names.length === 0) return render();
  const cover = { releaseId, kind: 'frames', names };
  state.cover = cover;
  render();
  let blob;
  try {
    blob = await buildCover(names);
  } catch {
    if (state.cover === cover) {
      dropCover();
      toast('Обложка не собралась — обнови страницу и попробуй ещё раз', 'danger');
      render();
    }
    return;
  }
  // Пока картинка собиралась, выбор могли поменять: тогда этот результат уже не нужен.
  if (state.cover !== cover) return;
  cover.blob = blob;
  cover.url = URL.createObjectURL(blob);
  render();
}

async function pickCoverFile(input) {
  const files = [...input.files];
  const releaseId = Number(params().get('id'));
  if (files.length === 0 || !releaseId) return;
  let blob;
  try {
    blob = await coverFromFiles(files);
  } catch {
    input.value = '';
    return toast(
      files.length > 1
        ? 'Какой-то из файлов не читается как картинка'
        : 'Файл не читается как картинка',
      'danger',
    );
  }
  dropCover();
  state.cover = { releaseId, kind: 'file', blob, url: URL.createObjectURL(blob) };
  render();
}

async function loadMoreJournal(button) {
  const path = listPath('journal');
  const data = cache.get(path);
  const last = data.items.at(-1);
  await whileBusy(button, async () => {
    try {
      const kind = params().get('kind');
      const next = await get(
        `/api/journal?before=${last.id}${kind && kind !== 'all' ? `&kind=${kind}` : ''}`,
      );
      cache.set(path, {
        items: [...data.items, ...next.items],
        exhausted: next.items.length < 100,
      });
    } catch (error) {
      toast(error.message, 'danger');
    }
  });
  render();
}

/**
 * Закрыть дравер. В «Релизах» `month` — отбор списка по месяцу, а не часть дравера:
 * раньше крестик сбрасывал и его, и список прыгал на последний месяц.
 */
const closedDrawer = () =>
  currentTab() === 'releases' ? { id: null, sub: null } : { id: null, sub: null, month: null };

// --- голосования ---------------------------------------------------------------

const votingPeriod = () => params().get('month') ?? state.me.period;
const votingPath = () => `/api/voting?period=${votingPeriod()}`;

async function votingClick(target) {
  const period = votingPeriod();
  const step = target.closest('[data-voting]');
  if (step?.dataset.voting === 'launch') {
    const data = cache.get(votingPath());
    const count = data?.candidates.length ?? 0;
    const agreed = await confirmDialog({
      text: `Разослать опросы за ${periodLabel(period)} в общий чат? Кандидатов ${count}, опросов ${data?.ballots.length ?? Math.ceil(count / 9)}, состав — как в предпросмотре. Отменить рассылку нельзя. После запуска новые посты в треде и «+» копят кандидатов уже на следующее голосование.`,
      confirmLabel: 'Разослать',
      cancelLabel: 'Отмена',
    });
    if (agreed)
      await mutate(step, '/api/voting/launch', { period }, 'Опросы разосланы в общий чат');
    return;
  }
  if (step?.dataset.voting === 'close') {
    const agreed = await confirmDialog({
      text: 'Закрыть голосование? Опросы в чате остановятся, голосовать дальше будет нельзя. Итоги и галочки по правилу появятся сразу.',
      confirmLabel: 'Закрыть',
      cancelLabel: 'Отмена',
    });
    if (agreed)
      await mutate(step, '/api/voting/close', { period }, 'Голосование закрыто, итоги посчитаны');
    return;
  }
  if (step?.dataset.voting === 'approve') {
    const winners = chosenWinners();
    const agreed = await confirmDialog({
      text: `Утвердить итоги? В план на ${periodLabel(period)} уйдут ${plural(winners.length, ['студия', 'студии', 'студий'])}, агент начнёт искать их в источниках в ближайший прогон. Непрошедшие уйдут из плана, итоги бот опубликует в чате.`,
      confirmLabel: 'Утвердить',
      cancelLabel: 'Отмена',
    });
    if (agreed) {
      await mutate(
        step,
        '/api/voting/approve',
        { period, winners },
        `Итоги утверждены: в плане ${plural(winners.length, ['студия', 'студии', 'студий'])}`,
      );
      picks.period = null;
    }
    return;
  }
  const viewSwitch = target.closest('[data-voting-view]');
  if (viewSwitch)
    return navigate({ view: viewSwitch.dataset.votingView === 'core' ? 'core' : null });
  const core = target.closest('[data-voting-core]');
  if (core) {
    const name = core.dataset.votingCore;
    const on = core.dataset.on === 'true';
    if (!on) {
      const agreed = await confirmDialog({
        text: `Убрать ${name} из ядра? Она перестанет идти в опрос каждый месяц. Вернуть можно здесь же или предложить постом в треде.`,
        confirmLabel: 'Убрать из ядра',
        cancelLabel: 'Отмена',
      });
      if (!agreed) return;
    }
    return mutate(
      core,
      '/api/voting/core',
      { period, name, on },
      on ? `${name} теперь в ядре` : `${name} убрана из ядра`,
    );
  }
  const remove = target.closest('[data-voting-remove]');
  if (remove)
    return mutate(
      remove,
      '/api/voting/candidate',
      { period, name: remove.dataset.votingRemove, on: false },
      'Кандидат убран',
    );
  const pick = target.closest('[data-voting-pick]');
  if (pick) {
    const entry = picks.chosen.get(pick.dataset.votingPick);
    if (entry) entry.on = !entry.on;
    renderedBodyKey = null;
    return render();
  }
  const planRemove = target.closest('[data-plan-remove]');
  if (planRemove) {
    const agreed = await confirmDialog({
      text: `Убрать ${planRemove.dataset.planName} из плана на ${periodLabel(period)}? Агент перестанет искать эту студию.`,
      confirmLabel: 'Убрать',
      cancelLabel: 'Отмена',
    });
    if (agreed)
      await mutate(
        planRemove,
        '/api/plan/remove',
        { id: Number(planRemove.dataset.planRemove) },
        'Убрано из плана',
      );
    return;
  }
  const flawed = target.closest('[data-plan-flawed]');
  if (flawed)
    return mutate(
      flawed,
      '/api/plan/update',
      { id: Number(flawed.dataset.planFlawed), status: 'flawed' },
      'Отмечено: залит с косяками',
    );
  const fixed = target.closest('[data-plan-fixed]');
  if (fixed)
    return mutate(
      fixed,
      '/api/plan/update',
      { id: Number(fixed.dataset.planFixed), status: 'uploaded' },
      'Отмечено: исправлено',
    );
}

document.addEventListener('submit', (event) => {
  const form = event.target.closest?.('[data-voting-form]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button');
  const field = form.querySelector('input');
  const value = field.value.trim();
  if (!value) return;
  const period = votingPeriod();
  if (form.dataset.votingForm === 'candidate')
    mutate(
      button,
      '/api/voting/candidate',
      { period, name: value, on: true },
      `Добавлено в кандидаты: ${value}`,
    );
  else if (form.dataset.votingForm === 'core')
    mutate(button, '/api/voting/core', { period, name: value, on: true }, `${value} теперь в ядре`);
  else mutate(button, '/api/plan/add', { period, studio: value }, `Добавлено в план: ${value}`);
});

// --- события ----------------------------------------------------------------

const JOURNAL_TABS = {
  member: 'members',
  month: 'months',
  release: 'releases',
  collection: 'collections',
};

document.addEventListener('click', async (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (
    target.closest(
      '[data-voting], [data-voting-view], [data-voting-core], [data-voting-remove], [data-voting-pick], [data-plan-remove], [data-plan-flawed], [data-plan-fixed]',
    )
  )
    return votingClick(target);
  const queued = queueAction(target, cache.get('/api/queue')?.control);
  if (queued) return mutate(queued.button, queued.path, queued.payload, queued.done);
  const older = target.closest('[data-queue-older]');
  if (older) return loadOlderFeed(older);
  const tabLink = target.closest('[data-tab], [data-tab-link]');
  if (tabLink && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    history.pushState(null, '', new URL(tabLink.href).search);
    render();
    return;
  }
  const filterButton = target.closest('[data-filter]');
  if (filterButton)
    return navigate(
      {
        [filterButton.dataset.filter]: filterButton.dataset.value,
        id: null,
        sub: null,
        month: null,
      },
      { replace: true },
    );
  if (target.closest('[data-close]')) return navigate(closedDrawer());
  const shareOpen = target.closest('[data-share-open]');
  if (shareOpen)
    return navigate({
      id: shareOpen.dataset.shareOpen,
      month: shareOpen.dataset.shareMonth ?? null,
    });
  const shareMark = target.closest('[data-share-mark]');
  if (shareMark) return toggleShareMark(shareMark);
  const sharePick = target.closest('[data-share-src]');
  if (sharePick) return pickShareSource(sharePick);
  const shareView = target.closest('[data-share-view]');
  if (shareView) {
    setDrawerView(shareView.dataset.shareView);
    return render();
  }
  const periodFilter = target.closest('[data-share-period-filter]');
  if (periodFilter)
    return navigate(
      {
        [periodFilter.dataset.sharePeriodFilter]: toggledPeriodFilter({
          name: periodFilter.dataset.sharePeriodFilter,
          value: periodFilter.dataset.value,
        }),
      },
      { replace: true },
    );
  if (target.closest('[data-share-period-reset]'))
    return navigate({ years: null, mons: null }, { replace: true });
  const shareSource = target.closest('[data-share-source]');
  if (shareSource)
    return navigate({ src: toggledSources(shareSource.dataset.shareSource) }, { replace: true });
  const shareToggle = target.closest('[data-share-toggle]');
  if (shareToggle)
    return navigate(
      {
        [shareToggle.dataset.shareToggle]:
          shareToggle.getAttribute('aria-pressed') === 'true' ? null : '1',
      },
      { replace: true },
    );
  const collectionStatus = target.closest('[data-collection-status]');
  if (collectionStatus)
    return saveCollection(
      collectionStatus,
      { status: collectionStatus.dataset.collectionStatus },
      'Статус сохранён',
    );
  const collectionToggle = target.closest('[data-collection-toggle]');
  if (collectionToggle)
    return saveCollection(
      collectionToggle,
      {
        [collectionToggle.dataset.collectionToggle]:
          collectionToggle.getAttribute('aria-pressed') !== 'true',
      },
      'Сохранено',
    );
  const peopleChip = target.closest('[data-people]');
  if (peopleChip) return navigate({ people: peopleChip.dataset.people }, { replace: true });
  const expelButton = target.closest('[data-expel]');
  if (expelButton) {
    return confirmDialog({
      text: expelText(expelButton.dataset.name, 0).replace(
        'Сейчас он ни в одном не состоит, но войти уже не сможет. ',
        '',
      ),
      confirmLabel: 'Выгнать отовсюду',
      cancelLabel: 'Отмена',
    }).then(
      (agreed) =>
        agreed &&
        mutate(
          expelButton,
          '/api/member/expel',
          { id: Number(expelButton.dataset.expel) },
          expelDone,
        ),
    );
  }
  const guestRemove = target.closest('[data-guest-remove]');
  if (guestRemove) {
    return confirmDialog({
      text: 'Забрать право войти? Новый ключ человек взять не сможет. Если он уже в канале, из канала это его не уберёт: выгоняет админ канала.',
      confirmLabel: 'Забрать',
      cancelLabel: 'Отмена',
    }).then(
      (agreed) =>
        agreed &&
        mutate(
          guestRemove,
          '/api/collection/guest',
          {
            id: Number(params().get('id')),
            userId: Number(guestRemove.dataset.guestRemove),
            on: false,
          },
          'Право войти забрано',
        ),
    );
  }
  const collectionFill = target.closest('[data-collection-fill]');
  if (collectionFill) {
    const on = collectionFill.getAttribute('aria-pressed') !== 'true';
    const period = collectionFill.dataset.collectionFill;
    return mutate(
      collectionFill,
      '/api/collection/fill',
      { id: Number(params().get('id')), periods: [period], on },
      on ? `В очереди: ${periodLabel(period)}` : 'Снято с очереди',
    );
  }
  const releaseTier = target.closest('[data-release-tier]');
  if (releaseTier)
    return navigate(
      { tier: releaseTier.dataset.releaseTier === 'all' ? null : releaseTier.dataset.releaseTier },
      { replace: true },
    );
  const releaseMonth = target.closest('[data-release-month]');
  if (releaseMonth) {
    // Последний месяц раскрыт сам: его сворачивание помним отдельной меткой.
    const period = releaseMonth.dataset.releaseMonth;
    const expanded = releaseMonth.getAttribute('aria-expanded') === 'true';
    const latest = cache.get('/api/releases')?.items[0]?.period;
    state.releaseMonths.delete(period);
    state.releaseMonths.delete(`-${period}`);
    if (!expanded) state.releaseMonths.add(period);
    else if (period === latest) state.releaseMonths.add(`-${period}`);
    const data = cache.get('/api/releases');
    if (data)
      patch(document.getElementById('releases-table'), releasesTable(data, state.releaseMonths));
    return;
  }
  const closureRemove = target.closest('[data-closure-remove]');
  if (closureRemove)
    return mutate(
      closureRemove,
      '/api/collection/closure',
      { id: Number(params().get('id')), remove: Number(closureRemove.dataset.closureRemove) },
      'Перерыв убран',
    );
  const collectionSkip = target.closest('[data-collection-skip]');
  if (collectionSkip) {
    const on = collectionSkip.getAttribute('aria-pressed') !== 'true';
    const period = collectionSkip.dataset.collectionSkip;
    return mutate(
      collectionSkip,
      '/api/collection/skip',
      { id: Number(params().get('id')), period, on },
      on ? `Отмечено: в месяце «${periodLabel(period)}» релиза не было` : 'Пометка снята',
    );
  }
  const monthsChip = target.closest('[data-months]');
  if (monthsChip) return navigate({ months: monthsChip.dataset.months }, { replace: true });
  const subButton = target.closest('[data-sub]');
  if (subButton) return navigate({ sub: subButton.dataset.sub }, { replace: true });
  const tierButton = target.closest('[data-grant-tier]');
  if (tierButton) {
    state.grant.tier = tierButton.dataset.grantTier;
    return render();
  }
  const frameButton = target.closest('[data-cover-frame]');
  if (frameButton) return toggleFrame(frameButton.dataset.coverFrame);
  const kindButton = target.closest('[data-scroll-kind]');
  if (kindButton) {
    state.grant.scrollKind = kindButton.dataset.scrollKind;
    return render();
  }
  const remindersSwitch = target.closest('[data-due-reminders]');
  if (remindersSwitch) return switchReminders(remindersSwitch);
  const deferButton = target.closest('[data-due-defer]');
  if (deferButton) return deferDue(deferButton);
  const deskRow = target.closest('[data-open-tab]');
  if (deskRow)
    return navigate({
      tab: deskRow.dataset.openTab,
      id: deskRow.dataset.openId,
      status: null,
      sub: null,
    });
  const journalRow = target.closest('[data-journal-target]');
  if (journalRow && !target.closest('button, a')) {
    const tab = JOURNAL_TABS[journalRow.dataset.journalTarget];
    if (tab)
      navigate({
        tab,
        id: journalRow.dataset.journalId,
        sub: null,
        kind: null,
        filter: null,
        status: null,
      });
    return;
  }
  const row = target.closest('[data-open-id]');
  if (row && !target.closest('button, a')) return navigate({ id: row.dataset.openId, sub: null });
  const actionButton = target.closest('[data-action]');
  if (actionButton) await runAction(actionButton);
});

document.addEventListener('input', (event) => {
  if (event.target.dataset?.votingAs) {
    const entry = picks.chosen.get(event.target.dataset.votingAs);
    if (entry) entry.as = event.target.value;
    return;
  }
  if (event.target.id === 'scroll-amount') {
    state.grant.scrollAmount = event.target.value;
    return;
  }
  const shareParam = { 'share-search': 'q', 'share-miss-search': 'mq' }[event.target.id];
  if (shareParam) {
    const next = params();
    if (event.target.value) next.set(shareParam, event.target.value);
    else next.delete(shareParam);
    history.replaceState(null, '', `?${next}`);
    mountSharing({ selected: next.get('id'), month: next.get('month') });
    return;
  }
  if (event.target.id === 'release-search') {
    const next = params();
    if (event.target.value) next.set('q', event.target.value);
    else next.delete('q');
    history.replaceState(null, '', `?${next}`);
    const data = cache.get('/api/releases');
    if (data)
      patch(document.getElementById('releases-table'), releasesTable(data, state.releaseMonths));
    return;
  }
  if (event.target.id === 'collection-search') {
    const next = params();
    if (event.target.value) next.set('q', event.target.value);
    else next.delete('q');
    history.replaceState(null, '', `?${next}`);
    const data = cache.get('/api/collections');
    if (data) patch(document.getElementById('collections-table'), collectionsTable(data));
    return;
  }
  if (event.target.id !== 'member-search') return;
  const next = params();
  if (event.target.value) next.set('q', event.target.value);
  else next.delete('q');
  history.replaceState(null, '', `?${next}`);
  const data = cache.get('/api/members');
  if (data) patch(document.getElementById('members-table'), membersTable(data));
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'voting-month' && /^\d{4}-\d{2}$/.test(event.target.value)) {
    picks.period = null;
    return navigate({ month: event.target.value.replace('-', '_') }, { replace: true });
  }
  if (event.target.dataset?.planResponsible) {
    return mutate(
      null,
      '/api/plan/update',
      { id: Number(event.target.dataset.planResponsible), responsible: event.target.value },
      'Ответственный сохранён',
    );
  }
  if (event.target.id === 'cover-file') pickCoverFile(event.target);
  const numberField = {
    'collection-price': 'priceStars',
    'collection-price-rub': 'priceRub',
    'collection-seats': 'seatLimit',
  }[event.target.id];
  if (numberField) {
    const field = numberField;
    const value = event.target.value.trim() === '' ? null : Number(event.target.value);
    if (value !== null && (!Number.isInteger(value) || value < 1))
      return toast('Нужно целое число больше нуля или пустое поле', 'danger');
    const done = {
      priceStars: value ? `Цена сохранена: ${value} звёзд` : 'Продажа за звёзды выключена',
      priceRub: value ? `Цена в рублях сохранена: ${rub(value)}` : 'Продажа за рубли выключена',
      seatLimit: value ? `Потолок сохранён: ${value}` : 'Потолок снят',
    };
    saveCollection(null, { [field]: value }, done[field]);
  }
  if (event.target.id === 'collection-archivist')
    saveCollection(null, { archivist: event.target.value.trim() || null }, 'Архивариус сохранён');
  if (event.target.id === 'collection-aliases')
    saveCollection(
      null,
      {
        aliases: event.target.value
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean),
      },
      'Имена сохранены: агент сверит их с логовом в ближайший час',
    );
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || drawer.hidden || event.defaultPrevented) return;
  if (document.querySelector('dialog[open], .ops-pop:not([hidden])')) return;
  event.preventDefault();
  navigate(closedDrawer());
});

window.addEventListener('popstate', () => render());
// Ссылка входа, открытая во вкладке, где уже висит экран входа, меняет только хеш — страница сама не перезагрузится.
window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#enter=')) location.reload();
});

// --- вход -----------------------------------------------------------------------

function renderLogin() {
  shell.hidden = true;
  let root = document.getElementById('login-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'login-root';
    document.body.append(root);
  }
  patch(root, loginView(state.login ?? {}));
}

function showLogin() {
  state.me = null;
  state.login ??= {};
  invalidate();
  renderLogin();
  return null;
}

async function enterWithLink() {
  const match = /^#enter=([\w-]+)$/.exec(location.hash);
  if (!match) return;
  // Токен из адреса убираем сразу: он одноразовый, а в истории и закладках ему не место.
  history.replaceState(null, '', location.pathname + location.search);
  try {
    await post('/api/session', { token: match[1] });
  } catch (error) {
    state.login = { error: error instanceof ApiError ? error.message : 'Не удалось войти' };
  }
}

async function start() {
  document.getElementById('brand-icon').innerHTML = String(icon('castle'));
  await enterWithLink();
  try {
    state.me = await get('/api/me');
  } catch (error) {
    if (error.status === 401) return showLogin();
    patch(body, errorBlock(error));
    return;
  }
  document.getElementById('login-root')?.remove();
  shell.hidden = false;
  await refreshCounts();
  renderFoot();
  render();
  setInterval(async () => {
    // Открытую форму или выпадающий список не трогаем: фоновое обновление стёрло бы ввод.
    if (
      document.hidden ||
      !state.me ||
      document.querySelector('.ops-pop:not([hidden]), dialog[open]') ||
      drawer.contains(document.activeElement)
    )
      return;
    invalidate();
    await refreshCounts();
    render();
  }, REFRESH_MS);
}

start();
