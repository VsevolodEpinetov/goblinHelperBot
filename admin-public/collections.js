import { classes, clock, html, icon, raw } from './ops.js';
import { capital, params, periodLabel } from './format.js';
import { mediaSrc } from './cover.js';
import { rosterPeople, rosterTitle } from './rosters.js';
import { recheckControl } from './recheck.js';

/** Ручной статус — намерение. Актуальна ли коллекция, админка считает сама: см. completeness. */
export const COLLECTION_STATUS = {
  kept: { label: 'Ведётся', tone: '', icon: 'history' },
  taken: { label: 'Занята', tone: '', icon: 'flag' },
  frozen: { label: 'Заморожена', tone: '', icon: 'clock' },
  archive: { label: 'Архив', tone: '', icon: 'archive' },
};
const STATUS_ORDER = ['kept', 'taken', 'frozen', 'archive'];
/** Отставание важно, пока коллекцию ведут; у замороженной и архивной это просто граница. */
const TRACKED = new Set(['kept', 'taken']);
const ROLE_LABELS = { creator: 'владелец', admin: 'админ', member: 'участник', none: 'не состоит' };
const FILTERS = [
  ['all', 'Все'],
  ['behind', 'Неполные'],
  ['queue', 'В очереди'],
  ['nochannel', 'Без канала'],
];
const FILL_STATUS = {
  queued: { label: 'в очереди', tone: '', icon: 'clock' },
  copying: { label: 'копируется', tone: 'warn', icon: 'hourglass' },
  done: { label: 'доложен', tone: 'ok', icon: 'circle-check' },
  failed: { label: 'не вышло', tone: 'danger', icon: 'circle-alert' },
};
const FILL_SOURCE = { auto: 'автопополнение', build: 'сборка', manual: '' };

const plural = (count, forms) => {
  const tens = count % 100;
  const ones = count % 10;
  if (tens > 10 && tens < 20) return forms[2];
  if (ones === 1) return forms[0];
  return ones >= 2 && ones <= 4 ? forms[1] : forms[2];
};

function statusBadge(status) {
  const known = COLLECTION_STATUS[status];
  return html`<span class="${classes('ops-status', known.tone)}">${icon(known.icon)}${known.label}</span>`;
}

function thumb(collection) {
  return collection.cover
    ? html`<img class="release-thumb" src="${mediaSrc(collection.cover)}" alt="" loading="lazy" />`
    : html`<span class="release-thumb empty">${icon('image')}</span>`;
}

function shown(items) {
  const query = params();
  const filter = query.get('filter') ?? 'all';
  const text = (query.get('q') ?? '').trim().toLowerCase();
  return items.filter((collection) => {
    if (text && !`${collection.studio} ${collection.title ?? ''} ${collection.archivist ?? ''}`.toLowerCase().includes(text)) return false;
    if (filter === 'behind') return TRACKED.has(collection.status) && ['behind', 'gaps'].includes(collection.completeness.state);
    if (filter === 'queue') return collection.queued > 0 || collection.buildStatus === 'queued' || collection.buildStatus === 'building';
    if (filter === 'nochannel') return !collection.hasChannel;
    return true;
  });
}

function gapCell(collection) {
  if (!collection.hasChannel) {
    if (collection.buildStatus === 'queued') return html`<span class="ops-status">${icon('clock')}сборка в очереди</span>`;
    if (collection.buildStatus === 'building') return html`<span class="ops-status warn">${icon('hourglass')}собирается</span>`;
    if (collection.buildStatus === 'failed') return html`<span class="ops-status danger">${icon('circle-alert')}сборка не вышла</span>`;
    return html`<span class="t3">канала нет</span>`;
  }
  return html`${completenessBadge(collection)}
    ${collection.queued ? html`<div class="ops-sub">в очереди ${collection.queued}</div>` : ''}`;
}

const monthsCount = (count) => `${count} ${plural(count, ['месяц', 'месяца', 'месяцев'])}`;

/** «Полная», «отстаёт на 3 месяца», «пробелы: 2» — одна плашка, без строки подробностей. */
function completenessStatus(collection) {
  const { state, lastHeld, behind, holes } = collection.completeness;
  if (state === 'unknown') return html`<span class="t3">в источниках не найдена</span>`;
  if (state === 'full') return html`<span class="ops-status ok">${icon('circle-check')}полная</span>`;
  if (!TRACKED.has(collection.status)) {
    return html`<span class="t3">${lastHeld ? `до ${periodLabel(lastHeld)}` : 'пустая'}</span>`;
  }
  if (state === 'behind') {
    return html`<span class="ops-status warn" title="Не хватает: ${behind.map((period) => periodLabel(period)).join(', ')}">${icon('circle-alert')}отстаёт на ${monthsCount(behind.length)}</span>`;
  }
  return html`<span class="ops-status warn" title="Пропущены: ${holes.map((period) => periodLabel(period)).join(', ')}">${icon('circle-alert')}пробелы: ${monthsCount(holes.length)}</span>`;
}

export function completenessBadge(collection) {
  const { state, lastHeld, holes } = collection.completeness;
  const detailed = state === 'behind' && TRACKED.has(collection.status);
  return html`${completenessStatus(collection)}
    ${detailed ? html`<div class="ops-sub">${lastHeld ? `последний: ${periodLabel(lastHeld)}` : 'пока пустая'}${holes.length ? `, ещё пробелов ${holes.length}` : ''}</div>` : ''}`;
}

export function collectionsTable(data) {
  const openId = Number(params().get('id'));
  const narrow = Boolean(openId);
  const rows = shown(data.items);
  if (!rows.length) return html`<div class="ops-empty">${icon('search-x')}Под отбор ничего не попало</div>`;
  return html`<div class="${classes('ops-table', narrow ? 'cols-releases-narrow' : 'cols-collections')}">
    <div class="ops-tr ops-thead"><span></span><span>Студия</span>
      ${narrow ? '' : html`<span>Статус</span><span>Архивариус</span><span class="right">Релизов</span><span>Полнота</span><span>Гоблин Шеф</span>`}</div>
    ${STATUS_ORDER.flatMap((status) => rows.filter((collection) => collection.status === status)).map(
      (collection) => html`<div class="${classes('ops-tr clickable middle', collection.id === openId && 'is-selected')}" data-open-id="${collection.id}">
        ${thumb(collection)}
        <div class="ops-cell"><div class="strong ops-ellipsis">${collection.studio}</div>
          ${narrow ? html`<div class="ops-sub">${COLLECTION_STATUS[collection.status].label}</div>` : ''}</div>
        ${narrow
          ? ''
          : html`<span>${statusBadge(collection.status)}</span>
              <span class="ops-ellipsis t2">${collection.archivist ?? ''}</span>
              <span class="num right">${collection.releases || ''}</span>
              <div class="ops-cell">${gapCell(collection)}</div>
              <span class="${classes(collection.hasChannel && !collection.canPost ? 'ops-status warn' : 't3')}">${collection.hasChannel ? html`${collection.canPost ? '' : icon('circle-alert')}${ROLE_LABELS[collection.lairRole]}` : ''}</span>`}
      </div>`,
    )}
  </div>`;
}

export function collectionsView(data) {
  const query = params();
  const filter = query.get('filter') ?? 'all';
  const tracked = data.items.filter((collection) => collection.hasChannel && TRACKED.has(collection.status));
  const full = tracked.filter((collection) => collection.completeness.state === 'full').length;
  return html`<div class="ops-toolbar">
      <div class="ops-row">
      <label class="ops-input ops-search">${icon('search')}<input id="collection-search" type="search" placeholder="Студия или архивариус" value="${query.get('q') ?? ''}" autocomplete="off" /></label>
      <div class="ops-chips">
        ${FILTERS.map(([value, label]) => html`<button type="button" class="ops-chip" data-filter="filter" data-value="${value}" aria-pressed="${String(filter === value)}">${label}</button>`)}
      </div>
      <span class="grow"></span>
      <div class="ops-row collection-create">
      <label class="ops-input collection-new"><input id="collection-new" type="text" placeholder="Новая студия" maxlength="200" autocomplete="off" /></label>
      <button class="ops-btn" data-action="collection-create">${icon('plus')}Завести коллекцию</button>
      </div>
      </div>
    </div>
    <div class="ops-hint collection-summary">Коллекций ${data.items.length}, с каналом ${data.items.filter((collection) => collection.hasChannel).length}. Из тех, что ведутся, полных ${full} из ${tracked.length}.</div>
    <div id="collections-table">${collectionsTable(data)}</div>`;
}

function buildBlock(collection) {
  if (collection.hasChannel) return '';
  const status = collection.buildStatus;
  const lairMonths = collection.months.filter((month) => month.lair).length;
  const scope = lairMonths
    ? `Агент заведёт канал и сложит в него ${lairMonths} ${plural(lairMonths, ['месяц', 'месяца', 'месяцев'])} этой студии из логова.`
    : 'В логове релизов этой студии не найдено: проверь другие имена в настройках, иначе канал выйдет пустым.';
  return html`<div class="ops-row">
      ${status === 'building'
        ? html`<span class="ops-status warn">${icon('hourglass')}агент собирает коллекцию</span>`
        : status === 'queued'
          ? html`<span class="ops-status">${icon('clock')}в очереди, агент возьмёт в ближайший час</span>
              <button class="ops-btn sm" data-action="collection-build-cancel">Снять</button>`
          : html`<button class="ops-btn primary" data-action="collection-build">${icon('bot')}Собрать агентом</button>`}
      ${status === 'failed' ? html`<span class="ops-status danger">${icon('circle-alert')}${collection.buildNote ?? 'не вышло'}</span>` : ''}
    </div>
    <div class="ops-hint">${scope}</div>`;
}
function fillCell({ collection, month }) {
  const fill = month.fill;
  if (month.packs.length) {
    return fill?.status === 'done' && FILL_SOURCE[fill.source] ? html`<span class="t3">${FILL_SOURCE[fill.source]}</span>` : '';
  }
  // Релиз был, просто в месяц логова его не залили: пометка «не было» тут неправда.
  if (!month.lair && month.inSources) return '';
  if (!month.lair) {
    return html`<button type="button" class="ops-chip" data-collection-skip="${month.period}" aria-pressed="${String(month.skipped)}" title="${SKIP_TITLE}">Релиза не было</button>`;
  }
  if (month.late) return html`<span class="t3" title="В коллекции уже лежат месяцы позже этого">по порядку не доложить</span>`;
  if (fill && (fill.status === 'copying' || fill.status === 'done')) {
    const status = FILL_STATUS[fill.status];
    return html`<span class="${classes('ops-status', status.tone)}">${icon(status.icon)}${status.label}</span>`;
  }
  if (!collection.canPost) return '';
  return html`<button type="button" class="ops-chip" data-collection-fill="${month.period}" aria-pressed="${String(fill?.status === 'queued')}">Доложить</button>
    ${fill?.status === 'failed' ? html`<span class="ops-status danger">${icon('circle-alert')}${fill.note ?? 'не вышло'}</span>` : ''}
    ${fill?.status === 'queued' && month.waitsFor.length ? html`<span class="ops-hint">ждёт: ${month.waitsFor.map((period) => periodLabel(period)).join(', ')}</span>` : ''}`;
}

const GUEST_SOURCE = { stars: 'купил за звёзды', sbp: 'перевёл по СБП', council: 'впустил совет' };

function guestsBlock(collection) {
  const guests = collection.guests;
  return html`<h3 class="section-title">Кому открыт вход${guests.length ? html` · ${guests.length}` : ''}</h3>
    <div class="ops-field"><span class="ops-label">Впустить участника</span><div data-slot="guest-select"></div></div>
    ${guests.length
      ? html`<div class="ops-table cols-collection-guests">
          ${guests.map(
            (guest) => html`<div class="ops-tr">
              <div class="ops-td"><div class="strong ops-ellipsis">${guest.name}</div>${guest.username ? html`<div class="muted">@${guest.username}</div>` : ''}</div>
              <div class="ops-td muted">${GUEST_SOURCE[guest.source]}</div>
              <div class="ops-td">${guest.joined ? html`<span class="ops-status ok">${icon('circle-check')}в канале</span>` : html`<span class="ops-status">${icon('hourglass')}ещё не вошёл</span>`}</div>
              <div class="ops-td"><button type="button" class="ops-btn ghost icon" data-guest-remove="${guest.userId}" title="Забрать право войти" aria-label="Забрать право войти у ${guest.name}">${icon('x')}</button></div>
            </div>`,
          )}
        </div>`
      : html`<div class="ops-hint">Пока никого. Те, кто уже состоит в канале, входят и без записи здесь.</div>`}`;
}

/** Месяц из `<input type="month">` (2026-11) в вид учёта (2026_11) и обратно. */
export const fromMonthInput = (value) => (value ? value.replace('-', '_') : null);

/** Перерывы студии: «закрыта с … по …» или «по сей день» вместо «релиза не было» помесячно. */
function closuresBlock(collection) {
  const range = (closure) => (closure.to
    ? `${capital(periodLabel(closure.from))} — ${periodLabel(closure.to)}`
    : `С ${periodLabel(closure.from)} по сей день`);
  const count = collection.closures.length;
  return html`<details class="ops-more closure-more">
    <summary>${icon('chevron-down')}Перерывы студии${count ? html` · ${count}` : ''}</summary>
    <div class="stack">
      ${collection.closures.map((closure) => html`<div class="ops-line">
        <span class="grow">${range(closure)}</span>
        <button type="button" class="ops-btn ghost icon" data-closure-remove="${closure.id}" title="Убрать перерыв" aria-label="Убрать перерыв: ${range(closure)}">${icon('x')}</button>
      </div>`)}
      <div class="closure-form">
        <div class="ops-field"><label class="ops-label" for="closure-from">Закрыта с</label>
          <label class="ops-input"><input id="closure-from" type="month" /></label></div>
        <div class="ops-field"><label class="ops-label" for="closure-to">по</label>
          <label class="ops-input"><input id="closure-to" type="month" /></label></div>
        <button type="button" class="ops-btn" data-action="closure-add">${icon('plus')}Добавить перерыв</button>
      </div>
      <div class="ops-hint">Пустое «по» — закрыта по сей день.</div>
    </div>
  </details>`;
}

const SKIP_TITLE = 'Студия в этом месяце ничего не выпускала: следующие месяцы не будут его ждать';

const isGap = (collection, month) =>
  collection.hasChannel && (month.lair || month.inSources) && !month.skipped && !month.packs.length;

function monthRow(collection, month) {
  const gap = isGap(collection, month);
  return html`<div class="${classes('ops-tr', gap && 'is-attn')}">
    <span class="strong">${capital(periodLabel(month.period))}</span>
    <div class="ops-cell">${month.packs.length
      ? month.packs.map((pack) => html`<div class="ops-ellipsis" title="${pack}">${pack}</div>`)
      : html`<span class="${classes(gap ? 'ops-status warn' : 't3')}">${gap ? icon('circle-alert') : ''}нет</span>`}</div>
    <span>${month.lair
      ? html`<a href="?tab=releases&id=${month.lair.releaseId}" data-tab-link title="Открыть релиз: подпись и обложка меняются там, в посте коллекции тоже">${month.lair.tier === 'plus' ? 'в расширенном' : 'есть'} · править</a>`
      : month.inSources && !month.packs.length
        ? html`<span class="t3" title="Студия выпустила релиз, но в логово его ещё не залили: отметь в «Шеринге» — в месяц или сразу в коллекцию">в источниках</span>`
        : html`<span class="t3">нет</span>`}</span>
    <div class="share-marks">${fillCell({ collection, month })}</div>
  </div>`;
}

function monthsSection(collection) {
  if (!collection.months.length) {
    return html`${buildBlock(collection)}${closuresBlock(collection)}
      <div class="ops-empty">${icon('calendar')}Ни в канале, ни в логове релизов этой студии не найдено</div>`;
  }
  const months = [...collection.months].reverse();
  const gaps = months.filter((month) => isGap(collection, month));
  const free = collection.months.filter((month) => month.lair && !month.packs.length && !month.late && (!month.fill || month.fill.status === 'failed'));
  const canFilter = gaps.length > 0 && gaps.length < months.length;
  const onlyGaps = canFilter && (params().get('months') ?? 'gaps') === 'gaps';
  const fillAll = collection.hasChannel && collection.canPost && free.length;
  return html`${buildBlock(collection)}
    ${collection.hasChannel && !collection.canPost && gaps.length
      ? html`<div class="ops-hint danger">Гоблин Шеф не может писать в этот канал, поэтому доложить нечем: владельцу канала нужно сделать его админом.</div>`
      : ''}
    ${canFilter || fillAll
      ? html`<div class="ops-row">
          ${canFilter
            ? html`<div class="ops-chips grow">
                <button type="button" class="ops-chip" data-months="gaps" aria-pressed="${String(onlyGaps)}">Пробелы · ${gaps.length}</button>
                <button type="button" class="ops-chip" data-months="all" aria-pressed="${String(!onlyGaps)}">Все · ${months.length}</button>
              </div>`
            : html`<span class="grow"></span>`}
          ${fillAll ? html`<button class="ops-btn sm" data-action="collection-fill-all">${icon('plus')}Доложить все недостающие (${free.length})</button>` : ''}
        </div>`
      : ''}
    ${closuresBlock(collection)}
    <div class="ops-table cols-collection-months">
      <div class="ops-tr ops-thead"><span>Месяц</span><span>В коллекции</span><span>В логове</span><span></span></div>
      ${(onlyGaps ? gaps : months).map((month) => monthRow(collection, month))}
    </div>`;
}

function settingsSection(collection, { council }) {
  const found = collection.lairNames.filter((name) => name !== collection.studio);
  return html`<dl class="kv">
    <dt>Статус</dt>
    <dd><div class="ops-chips">${STATUS_ORDER.map(
      (status) => html`<button type="button" class="ops-chip" data-collection-status="${status}" aria-pressed="${String(collection.status === status)}">${COLLECTION_STATUS[status].label}</button>`,
    )}</div></dd>
    <dt><label for="collection-archivist">Архивариус</label></dt>
    <dd><label class="ops-input"><input id="collection-archivist" type="text" value="${collection.archivist ?? ''}" maxlength="100" placeholder="кто ведёт коллекцию" autocomplete="off" /></label></dd>
    <dt><label for="collection-aliases">Другие имена</label></dt>
    <dd><label class="ops-input"><input id="collection-aliases" type="text" value="${collection.aliases.join(', ')}" placeholder="через запятую, как студия названа в месяцах" autocomplete="off" /></label>
      ${found.length ? html`<div class="ops-hint">В логове найдена как: ${found.join(', ')}</div>` : ''}</dd>
    ${collection.hasChannel
      ? html`<dt title="${collection.autoFill ? 'Агент копирует релиз в коллекцию, как только тот выходит в месяце' : 'Новые релизы появятся как пробелы, докладывать их надо кнопкой'}">Новые релизы</dt>
          <dd><button type="button" class="ops-chip" data-collection-toggle="autoFill" aria-pressed="${String(collection.autoFill)}" ${collection.canPost ? '' : raw('disabled')}>Докладывать сразу</button></dd>`
      : ''}
    ${council
      ? html`<dt>Мини-апка</dt>
          <dd><button type="button" class="ops-chip" data-collection-toggle="listed" aria-pressed="${String(collection.listed)}">Показывать в каталоге</button></dd>`
      : ''}
    ${collection.hasChannel
      ? html`<dt>Гоблин Шеф</dt>
          <dd>${collection.canPost
            ? html`<span>${ROLE_LABELS[collection.lairRole]}, может пополнять</span>`
            : html`<span class="ops-status warn">${icon('circle-alert')}${ROLE_LABELS[collection.lairRole]}, писать в канал не может</span>`}</dd>
          <dt title="Агент сам перечитывает канал раз в час. Если релиз выложили руками и он нужен в админке сразу, перепроверь">Проверка канала</dt>
          <dd><div class="ops-row">${recheckControl({ recheck: collection.recheck, action: 'recheck-collection', label: 'Перепроверить сейчас' })}
            ${collection.scannedAt ? html`<span class="t3">последняя в ${clock(collection.scannedAt)}</span>` : ''}</div></dd>`
      : ''}
  </dl>`;
}

function priceTitle(collection) {
  if (collection.priceStars) return 'Купивший получает ключ в канал от бота. Бот должен быть в канале админом с правом приглашать, иначе мини-апка место не продаст';
  return collection.priceRub
    ? 'За звёзды не продаётся: купить могут только те, кому открыт перевод по СБП'
    : 'Пока цены нет, в коллекцию входят только те, кого впустил совет';
}

function accessSection(collection) {
  return html`<dl class="kv">
      <dt title="${priceTitle(collection)}"><label for="collection-price">Цена доступа</label></dt>
      <dd><label class="ops-input collection-number"><input id="collection-price" type="number" inputmode="numeric" min="1" max="100000" step="1" value="${collection.priceStars ?? ''}" placeholder="не продаётся" autocomplete="off" /><span class="ops-hint">звёзд</span></label></dd>
      <dt title="Видна тем, у кого есть трофей «Знаток людских банков». Скрин перевода принимает бот, зачёт — в разделе «Оплаты СБП»"><label for="collection-price-rub">Цена в рублях</label></dt>
      <dd><label class="ops-input collection-number"><input id="collection-price-rub" type="number" inputmode="numeric" min="1" max="1000000" step="1" value="${collection.priceRub ?? ''}" placeholder="только звёзды" autocomplete="off" /><span class="ops-hint">₽</span></label></dd>
      <dt title="Считаются все участники канала и те, кто получил доступ, но ещё не вошёл. Мест нет — продажа встаёт сама"><label for="collection-seats">Потолок мест</label></dt>
      <dd><label class="ops-input collection-number"><input id="collection-seats" type="number" inputmode="numeric" min="1" max="200000" step="1" value="${collection.seatLimit ?? ''}" placeholder="без потолка" autocomplete="off" /><span class="ops-hint">человек</span></label></dd>
    </dl>
    ${guestsBlock(collection)}`;
}

function collectionTabs(collection, { council }) {
  const gaps = collection.months.filter((month) => isGap(collection, month)).length;
  const tabs = [
    ['months', gaps ? `Месяцы · ${gaps}` : 'Месяцы'],
    ['settings', 'Настройки'],
  ];
  if (council && collection.hasChannel) {
    tabs.push(['access', 'Вход и продажа'], ['people', rosterTitle(collection.roster)]);
  }
  return tabs;
}

function collectionSection(collection, { sub, council }) {
  if (sub === 'settings') return settingsSection(collection, { council });
  if (sub === 'access') return accessSection(collection);
  if (sub === 'people') return rosterPeople(collection.roster);
  return monthsSection(collection);
}

export function collectionDrawer(collection, { council }) {
  const tabs = collectionTabs(collection, { council });
  const wanted = params().get('sub');
  const sub = tabs.some(([value]) => value === wanted) ? wanted : 'months';
  const { state, lastHeld, holes } = collection.completeness;
  const behindNote = state === 'behind' && TRACKED.has(collection.status)
    ? `${lastHeld ? `последний: ${periodLabel(lastHeld)}` : 'пока пустая'}${holes.length ? `, ещё пробелов ${holes.length}` : ''}`
    : '';
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${collection.studio}</div>
        ${collection.hasChannel
          ? html`<div class="ops-meta">${completenessStatus(collection)}${behindNote ? html`<span>${behindNote}</span>` : ''}</div>
              <div class="ops-meta">
                <span>${collection.releases} ${plural(collection.releases, ['релиз', 'релиза', 'релизов'])} в канале</span>
                ${collection.loose ? html`<span>вне месяцев ${collection.loose}</span>` : ''}
                ${collection.subscribers === null ? '' : html`<span>${collection.subscribers} ${plural(collection.subscribers, ['подписчик', 'подписчика', 'подписчиков'])}</span>`}
              </div>`
          : html`<div class="ops-meta"><span>канала нет</span></div>`}
      </div>
      ${collection.channelUrl ? html`<a class="ops-btn sm" href="${collection.channelUrl}" target="_blank" rel="noopener">${icon('external-link')}Канал</a>` : ''}
      <button class="ops-btn ghost icon" data-close title="Закрыть (Esc)" aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="drawer-tabs">
      <div class="ops-seg sm" role="group" aria-label="Раздел карточки">
        ${tabs.map(([value, label]) => html`<button type="button" data-sub="${value}" aria-pressed="${String(sub === value)}">${label}</button>`)}
      </div>
    </div>
    <div class="ops-drawer-body stack">${collectionSection(collection, { sub, council })}</div>`;
}
