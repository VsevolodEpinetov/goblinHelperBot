import { classes, html, icon, number, patch } from './ops.js';
import { get } from './api.js';
import { capital, params, periodLabel } from './format.js';

/**
 * Раздел «Шеринг»: что есть в источниках по студиям и месяцам и что из этого уже в логове.
 *
 * Снимок целиком считает пайплайн и кладёт на сервер; здесь он только показывается.
 * Рисуем лишь строки, попавшие в окно: студий около двух тысяч, заполненных клеток — десятки тысяч.
 */

const SOURCES = ['k2m', 'mpe', 'sop', 'bunker'];
const SOURCE_LABELS = { k2m: 'K2M', mpe: 'MPE', sop: 'SOP', bunker: 'Bunker' };
const MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

const ROW_HEIGHT = 26;
const CELL_WIDTH = 22;
const NAME_WIDTH = 260;
const HEAD_HEIGHT = 40;
/** Строк сверх окна с каждой стороны: при прокрутке колесом пустоты не видно. */
const OVERSCAN = 10;
const STALE_AFTER_MS = 8 * 24 * 60 * 60 * 1000;
const VARIANTS_SHOWN = 12;

/** Коды таблицы «БГ»: 0 залит, 1 ждём, 2 есть не залит, 3 залит с косяками, 4 нет в БГБ. */
const LAIR_STATUS = {
  0: { label: 'в логове', tone: 'ok', icon: 'circle-check' },
  1: { label: 'ждём', tone: '', icon: 'clock' },
  2: { label: 'есть, не залит', tone: '', icon: 'clock' },
  3: { label: 'в логове, с замечаниями', tone: 'warn', icon: 'circle-alert' },
  4: { label: 'нет в БГБ', tone: '', icon: 'minus' },
};
const isUploaded = (lair) => lair?.status === 0 || lair?.status === 3;
const isWanted = (lair) => lair?.status === 1 || lair?.status === 2;
/** Расширенную группу таблица «БГ» не ведёт: что в ней лежит, снимок берёт из указателя релизов. */
const PLUS_STATUS = { label: 'в расширенном', tone: 'ok', icon: 'plus' };
const inLair = (cell) => isUploaded(cell.lair) || Boolean(cell.plus);

const LAIR_FILTERS = [
  ['all', 'Всё'],
  ['missing', 'Нет в логове'],
  ['wanted', 'Ждём'],
  ['have', 'В логове'],
  ['marked', 'Помечено'],
];
const LAIR_TESTS = {
  all: (cell) => cell.count > 0 || Boolean(cell.lair) || Boolean(cell.plus),
  missing: (cell) => cell.count > 0 && !inLair(cell),
  wanted: (cell) => isWanted(cell.lair),
  have: inLair,
  marked: (cell) => Boolean(cell.marks),
};

const TIERS = ['regular', 'plus', 'collection'];
const TIER_LABELS = { regular: 'в обычный', plus: 'в расширенный', collection: 'в коллекцию' };
/** Ключ имени студии для сверки с коллекциями: без регистра, пробелов и знаков. */
const nameKey = (name) => String(name).toLowerCase().replace(/[^a-z0-9а-яё]/g, '');
const hasCollection = (studio) => [studio.name, ...studio.variants].some((name) => sharing.collections.has(nameKey(name)));
/** Статусы пометки ведёт агент пайплайна; снять её можно, пока он не взял релиз в работу. */
const MARK_STATUS = {
  queued: { label: 'в очереди', tone: '', icon: 'flag' },
  building: { label: 'собирается', tone: '', icon: 'clock' },
  review: { label: 'на превью', tone: '', icon: 'image' },
  shipped: { label: 'залит', tone: 'ok', icon: 'circle-check' },
  failed: { label: 'не вышло', tone: 'warn', icon: 'circle-alert' },
};
const isPending = (mark) => mark && mark.status !== 'shipped';

export const sharing = { status: 'idle', data: null, error: null, marks: new Map(), marksVersion: 0, collections: new Set() };

const markKey = (studio, period) => `${studio}|${period}`;

/** Принять свежий список пометок: и после загрузки, и после каждого переключения. */
export function applyMarks(items) {
  const marks = new Map();
  for (const mark of items) {
    const key = markKey(mark.studio, mark.period);
    marks.set(key, { ...marks.get(key), [mark.tier]: mark });
  }
  sharing.marks = marks;
  sharing.marksVersion += 1;
}

const escape = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const plural = (count, forms) => {
  const tail = count % 100;
  if (tail >= 11 && tail <= 14) return forms[2];
  return forms[count % 10 === 1 ? 0 : count % 10 >= 2 && count % 10 <= 4 ? 1 : 2];
};
const filesLabel = (count) => `${count} ${plural(count, ['файл', 'файла', 'файлов'])}`;

function sizeLabel(bytes) {
  if (!bytes) return '';
  const gigabytes = bytes / 1024 ** 3;
  if (gigabytes >= 1) return `${gigabytes.toFixed(gigabytes >= 10 ? 0 : 1).replace('.', ',')} ГБ`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} МБ`;
}

/** Снимок, приведённый к виду для отрисовки: клетки студии списком по возрастанию месяца. */
function prepare(snapshot) {
  const monthIndex = new Map(snapshot.months.map((period, index) => [period, index]));
  const studios = snapshot.studios.map((studio) => {
    const periods = [...new Set([...Object.keys(studio.cells), ...Object.keys(studio.lair ?? {}), ...Object.keys(studio.plus ?? {})])].sort();
    return {
      name: studio.name,
      variants: studio.variants,
      hay: [studio.name, ...studio.variants].join(' ').toLowerCase(),
      cells: periods.map((period) => ({
        period,
        column: monthIndex.get(period),
        sources: studio.cells[period] ?? {},
        lair: studio.lair?.[period] ?? null,
        plus: studio.plus?.[period] ?? null,
      })),
    };
  });
  return {
    builtAt: snapshot.builtAt,
    months: snapshot.months,
    studios,
    byName: new Map(studios.map((studio) => [studio.name, studio])),
    unparsed: snapshot.unparsed ?? { total: 0, bySource: {}, names: [] },
  };
}

export async function loadSharing({ force = false } = {}) {
  if (sharing.status === 'loading' || (sharing.status === 'ready' && !force)) return;
  sharing.status = sharing.data ? 'ready' : 'loading';
  try {
    const [snapshot, marks, collections] = await Promise.all([get('/api/sharing'), get('/api/sharing/marks'), get('/api/collections')]);
    sharing.collections = new Set(collections.items.filter((item) => item.hasChannel && item.canPost).flatMap((item) => item.names.map(nameKey)));
    sharing.data = prepare(snapshot);
    applyMarks(marks.items);
    sharing.status = 'ready';
    sharing.error = null;
    grid.signature = null;
  } catch (error) {
    if (error.status === 401) {
      sharing.status = 'idle';
      throw error;
    }
    sharing.status = error.status === 404 ? 'missing' : 'error';
    sharing.error = error;
  }
}

// --- фильтры из адреса ---------------------------------------------------------

function filters() {
  const query = params();
  const hidden = new Set((query.get('src') ?? '').split(',').filter(Boolean));
  const lair = query.get('lair');
  const listOf = (name) => (query.get(name) ?? '').split(',').filter(Boolean);
  return {
    years: listOf('years'),
    months: listOf('mons'),
    view: query.get('view') === 'unparsed' ? 'unparsed' : 'grid',
    search: (query.get('q') ?? '').trim().toLowerCase(),
    sources: SOURCES.filter((source) => !hidden.has(source)),
    lair: lair in LAIR_TESTS ? lair : 'all',
    skipSingles: query.get('once') === '1',
    sort: query.get('sort') === 'count' ? 'count' : 'name',
    missSearch: (query.get('mq') ?? '').trim().toLowerCase(),
  };
}

/** Месяцы-столбцы под отбор по годам и месяцам: пустой отбор — все. */
function visibleMonths(data, filter) {
  return data.months.filter((period) => {
    const [year, month] = period.split('_');
    return (!filter.years.length || filter.years.includes(year)) && (!filter.months.length || filter.months.includes(month));
  });
}

/** Строки под текущие фильтры: у каждой — только те клетки, что прошли отбор. */
function visibleRows(data, filter) {
  const test = LAIR_TESTS[filter.lair];
  const columns = new Map(visibleMonths(data, filter).map((period, index) => [period, index]));
  const rows = [];
  for (const studio of data.studios) {
    if (filter.search && !studio.hay.includes(filter.search)) continue;
    // Разовая студия — та, у которой за всю историю один месяц.
    if (filter.skipSingles && studio.cells.length <= 1) continue;
    const cells = [];
    for (const cell of studio.cells) {
      if (!columns.has(cell.period)) continue;
      const count = filter.sources.reduce((sum, source) => sum + (cell.sources[source] ? 1 : 0), 0);
      const shown = { ...cell, column: columns.get(cell.period), count, marks: sharing.marks.get(markKey(studio.name, cell.period)) ?? null };
      if (test(shown)) cells.push(shown);
    }
    if (cells.length) rows.push({ studio, cells });
  }
  if (filter.sort === 'count') rows.sort((left, right) => right.cells.length - left.cells.length || left.studio.name.localeCompare(right.studio.name));
  return rows;
}

// --- разметка -----------------------------------------------------------------

export const SHARING_SHELL = html`<div id="sharing-toolbar"></div><div id="sharing-area" class="share-area"></div>`;

/** Для шапки раздела: когда пайплайн собрал снимок. Старше недели — значит, прогон пропущен. */
export function snapshotStatus() {
  if (!sharing.data) return '';
  const built = new Date(sharing.data.builtAt);
  const label = `${built.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}, ${built.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  return Date.now() - built.getTime() > STALE_AFTER_MS
    ? html`<span class="ops-status warn">${icon('circle-alert')}Снимок от ${label} — старше недели</span>`
    : html`<div class="ops-last">${icon('clock')}снимок от ${label}</div>`;
}

const LEGEND = html`<span class="share-legend">источников
  <span class="share-ramp"><i class="share-cell level-1"></i><i class="share-cell level-2"></i><i class="share-cell level-3"></i><i class="share-cell level-4"></i></span>1–4
  <i class="share-cell level-2">${icon('check')}</i>в логове
  <i class="share-cell level-2">${icon('clock')}</i>ждём
  <i class="share-cell level-2 is-marked">${icon('flag')}</i>доложить</span>`;

function segment({ name, value, options, label }) {
  return html`<div class="ops-seg" role="group" aria-label="${label}">
    ${options.map(([option, text]) => html`<button type="button" data-filter="${name}" data-value="${option}" aria-pressed="${String(value === option)}">${text}</button>`)}
  </div>`;
}

function toolbar(data, filter) {
  const viewSwitch = html`<div class="ops-seg" role="group" aria-label="Что показать">
    <button type="button" data-filter="view" data-value="grid" aria-pressed="${String(filter.view === 'grid')}">Матрица</button>
    <button type="button" data-filter="view" data-value="unparsed" aria-pressed="${String(filter.view === 'unparsed')}">Не разобрано
      <span class="ops-count">${number(data.unparsed.total)}</span></button>
  </div>`;
  if (filter.view === 'unparsed') {
    return html`<div class="ops-toolbar">
      <div class="ops-row">${viewSwitch}
        <label class="ops-input ops-search">${icon('search')}<input id="share-miss-search" type="search" placeholder="Искать в именах: Loyalty, 2024, patreon" autocomplete="off" /></label>
        <span class="ops-hint" id="share-summary"></span></div>
    </div>`;
  }
  return html`<div class="ops-toolbar">
    <div class="ops-row">${viewSwitch}
      <label class="ops-input ops-search">${icon('search')}<input id="share-search" type="search" placeholder="Студия: Artisan, Loot, Ghamak" autocomplete="off" /></label>
      <span class="ops-hint" id="share-summary"></span>
      <span class="grow"></span>${LEGEND}</div>
    <div class="ops-row share-filters">
      <div class="ops-chips" role="group" aria-label="Источники">
        ${SOURCES.map((source) => html`<button type="button" class="ops-chip" data-share-source="${source}" aria-pressed="${String(filter.sources.includes(source))}">${SOURCE_LABELS[source]}</button>`)}
      </div>
      ${segment({ name: 'lair', value: filter.lair, options: LAIR_FILTERS, label: 'Что с релизом в логове' })}
      <button type="button" class="ops-chip" data-share-toggle="once" aria-pressed="${String(filter.skipSingles)}">Без разовых студий</button>
      ${segment({ name: 'sort', value: filter.sort, options: [['name', 'По алфавиту'], ['count', 'По числу релизов']], label: 'Порядок студий' })}
    </div>
    <div class="ops-row share-filters">
      <div class="ops-chips" role="group" aria-label="Годы">
        ${[...new Set(data.months.map((period) => period.slice(0, 4)))].reverse().map((year) => html`<button type="button" class="ops-chip" data-share-period-filter="years" data-value="${year}" aria-pressed="${String(filter.years.includes(year))}">${year}</button>`)}
      </div>
      <div class="ops-chips" role="group" aria-label="Месяцы">
        ${MONTH_SHORT.map((label, index) => {
          const value = String(index + 1).padStart(2, '0');
          return html`<button type="button" class="ops-chip" data-share-period-filter="mons" data-value="${value}" aria-pressed="${String(filter.months.includes(value))}">${label}</button>`;
        })}
      </div>
      ${filter.years.length || filter.months.length ? html`<button type="button" class="ops-btn ghost sm" data-share-period-reset>${icon('x')}Все месяцы</button>` : ''}
    </div>
  </div>`;
}

function cellLabel(studio, cell) {
  const parts = [];
  if (cell.count) parts.push(`${cell.count} ${plural(cell.count, ['источник', 'источника', 'источников'])}`);
  if (cell.lair) parts.push(LAIR_STATUS[cell.lair.status].label);
  if (cell.plus) parts.push(PLUS_STATUS.label);
  for (const tier of TIERS) if (cell.marks?.[tier]) parts.push(`доложить ${TIER_LABELS[tier]}: ${MARK_STATUS[cell.marks[tier].status].label}`);
  return `${studio.name}, ${periodLabel(cell.period)}: ${parts.join(', ')}`;
}

function rowMarkup({ row, index, selected, month }) {
  const { studio, cells } = row;
  const isSelected = studio.name === selected;
  const name = escape(studio.name);
  let markup = `<div class="share-row${isSelected ? ' is-selected' : ''}" style="top:${HEAD_HEIGHT + index * ROW_HEIGHT}px">`;
  markup += `<button type="button" class="share-name" data-share-open="${name}" title="${name}"><span class="num">${index + 1}</span>${name}</button>`;
  for (const cell of cells) {
    const flagged = TIERS.some((tier) => isPending(cell.marks?.[tier]));
    const mark = flagged ? 'flag' : isUploaded(cell.lair) ? 'check' : cell.plus ? PLUS_STATUS.icon : isWanted(cell.lair) ? 'clock' : null;
    const picked = isSelected && cell.period === month ? ' is-picked' : '';
    markup += `<button type="button" class="share-cell level-${Math.min(4, cell.count)}${flagged ? ' is-marked' : ''}${picked}" style="left:${NAME_WIDTH + cell.column * CELL_WIDTH + 2}px"`;
    markup += ` data-share-open="${name}" data-share-month="${cell.period}" aria-label="${escape(cellLabel(studio, cell))}">${mark ? icon(mark) : ''}</button>`;
  }
  return `${markup}</div>`;
}

function headMarkup(months) {
  const cells = months.map((period, index) => {
    const [year, month] = period.split('_');
    const january = month === '01';
    return `<div class="share-month${january ? ' january' : ''}" style="left:${NAME_WIDTH + index * CELL_WIDTH}px" title="${escape(capital(periodLabel(period)))}">
      <span class="share-year">${january || index === 0 ? year : ''}</span><span>${MONTH_SHORT[Number(month) - 1]}</span></div>`;
  });
  return `<div class="share-head"><div class="share-corner">Студия</div>${cells.join('')}</div>`;
}

// --- окно строк -----------------------------------------------------------------

const grid = { area: null, rows: [], signature: null, marksVersion: 0, window: null, selected: null, month: null, frame: 0, width: 0, right: 0 };

function paintWindow() {
  const { area, rows } = grid;
  if (!area?.isConnected) return;
  const layer = area.querySelector('.share-rows');
  if (!layer) return;
  const first = Math.max(0, Math.floor((area.scrollTop - HEAD_HEIGHT) / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((area.scrollTop + area.clientHeight) / ROW_HEIGHT) + OVERSCAN);
  const key = `${first}:${last}:${grid.signature}:${grid.marksVersion}:${grid.selected}:${grid.month}`;
  if (grid.window === key) return;
  grid.window = key;
  let markup = '';
  for (let index = first; index < last; index += 1) markup += rowMarkup({ row: rows[index], index, selected: grid.selected, month: grid.month });
  layer.innerHTML = markup;
}

function schedulePaint() {
  cancelAnimationFrame(grid.frame);
  grid.frame = requestAnimationFrame(paintWindow);
}

// Карточка студии сужает матрицу слева направо. Держим правый край на месте:
// иначе свежие месяцы, ради которых её открыли, уезжают под карточку.
const resizeWatch = new ResizeObserver(() => {
  const { area } = grid;
  if (area?.isConnected) {
    // От запомненного края, а не сдвигом на разницу: у правого упора браузер уже подвинул прокрутку сам.
    if (grid.width && grid.width !== area.clientWidth) area.scrollLeft = grid.right - area.clientWidth;
    grid.width = area.clientWidth;
    grid.right = area.scrollLeft + area.clientWidth;
  }
  schedulePaint();
});

/** Ширина уже другая, а наблюдатель ещё не отработал — край пока прежний, не затираем его. */
function rememberEdge(area) {
  if (area.clientWidth === grid.width) grid.right = area.scrollLeft + area.clientWidth;
}

function mountGrid({ area, data, filter }) {
  const signature = JSON.stringify([data.builtAt, filter.search, filter.sources, filter.lair, filter.skipSingles, filter.sort, filter.years, filter.months]);
  const months = visibleMonths(data, filter);
  const fresh = grid.area !== area || !area.querySelector('.share-canvas');
  const sameRows = grid.signature === signature;
  if (!fresh && sameRows && grid.marksVersion === sharing.marksVersion) return paintWindow();
  grid.rows = visibleRows(data, filter);
  grid.signature = signature;
  grid.marksVersion = sharing.marksVersion;
  grid.window = null;
  const width = NAME_WIDTH + months.length * CELL_WIDTH;
  const height = HEAD_HEIGHT + grid.rows.length * ROW_HEIGHT;
  // Столбцы меняются вместе с отбором по годам и месяцам — холст строим заново.
  const columnsChanged = grid.columns !== months.join(',');
  grid.columns = months.join(',');
  if (fresh || columnsChanged) {
    resizeWatch.disconnect();
    grid.area = area;
    grid.width = 0;
    // Линия перед каждым январём — фоном, а не элементами: она одна на все строки.
    // При отборе по месяцам годы неравной длины, и линия только врала бы.
    const january = months.findIndex((period) => period.endsWith('_01'));
    const lines = filter.months.length ? '' : `--january:${Math.max(0, january) * CELL_WIDTH}px;--year:${12 * CELL_WIDTH}px`;
    area.innerHTML = `<div class="share-canvas${filter.months.length ? ' no-lines' : ''}" style="width:${width}px;${lines}">${headMarkup(months)}<div class="share-lines"></div><div class="share-rows"></div></div>
      <div class="ops-empty share-none" hidden>${icon('search-x')}Под такой отбор ничего не подходит</div>`;
    if (fresh) area.addEventListener('scroll', () => { hideTip(); schedulePaint(); rememberEdge(area); }, { passive: true });
    resizeWatch.observe(area);
    // Свежие месяцы справа — с них и начинаем: ради них сюда и заходят.
    area.scrollLeft = area.scrollWidth;
    // Край запоминаем сразу: карточка из адреса сужает матрицу раньше первого замера наблюдателя.
    grid.width = area.clientWidth;
    grid.right = area.scrollLeft + area.clientWidth;
  } else if (!sameRows) {
    area.scrollTop = 0;
  }
  area.querySelector('.share-canvas').style.height = `${height}px`;
  area.querySelector('.share-none').hidden = grid.rows.length > 0;
  const cells = grid.rows.reduce((sum, row) => sum + row.cells.length, 0);
  const summary = document.getElementById('share-summary');
  if (summary) summary.textContent = `${number(grid.rows.length)} ${plural(grid.rows.length, ['студия', 'студии', 'студий'])} · ${number(cells)} ${plural(cells, ['релиз', 'релиза', 'релизов'])}`;
  paintWindow();
}

function mountUnparsed({ area, data, filter }) {
  const names = data.unparsed.names.filter((entry) => !filter.missSearch || `${entry.f} ${entry.s}`.toLowerCase().includes(filter.missSearch));
  const bySource = SOURCES.filter((source) => data.unparsed.bySource[source]).map((source) => `${SOURCE_LABELS[source]} ${number(data.unparsed.bySource[source])}`);
  grid.area = null;
  patch(
    area,
    html`<div class="share-miss">
      <p class="ops-hint">Архивы, в имени которых парсер не нашёл месяц, поэтому в матрицу они не попали.
        Показана выборка из ${number(data.unparsed.names.length)} имён: по ней ищутся форматы, которых парсер ещё не знает.</p>
      ${names.length
        ? html`<div class="share-miss-list">${names.map(
            (entry) => html`<div class="share-miss-row"><span class="share-source">${SOURCE_LABELS[entry.s] ?? entry.s}</span>
              <span class="share-file">${entry.f}</span>${entry.n > 1 ? html`<span class="num t3">×${entry.n}</span>` : ''}</div>`,
          )}</div>`
        : html`<div class="ops-empty">${icon('search-x')}Таких имён в выборке нет</div>`}
    </div>`,
  );
  const summary = document.getElementById('share-summary');
  if (summary) summary.textContent = bySource.join(' · ');
}

/** Отрисовать раздел в уже вставленную оболочку SHARING_SHELL. Вызывать можно сколько угодно раз. */
export function mountSharing({ selected, month }) {
  const data = sharing.data;
  const filter = filters();
  const area = document.getElementById('sharing-area');
  const bar = document.getElementById('sharing-toolbar');
  if (!data || !area || !bar) return;
  patch(bar, toolbar(data, filter));
  // Значение поиска в разметку не кладём: иначе каждая буква перерисовывала бы панель и поле теряло фокус.
  const search = document.getElementById(filter.view === 'grid' ? 'share-search' : 'share-miss-search');
  const stored = params().get(filter.view === 'grid' ? 'q' : 'mq') ?? '';
  if (search && document.activeElement !== search && search.value !== stored) search.value = stored;
  area.classList.toggle('is-list', filter.view === 'unparsed');
  grid.selected = selected;
  grid.month = month;
  if (filter.view === 'unparsed') mountUnparsed({ area, data, filter });
  else mountGrid({ area, data, filter });
}

// --- подсказка над клеткой -------------------------------------------------------

let tip = null;

function hideTip() {
  if (tip) tip.hidden = true;
}

function showTip(button, event) {
  const studio = sharing.data?.byName.get(button.dataset.shareOpen);
  const cell = studio?.cells.find((entry) => entry.period === button.dataset.shareMonth);
  if (!cell) return hideTip();
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'share-tip';
    document.body.append(tip);
  }
  const active = new Set(filters().sources);
  const sources = SOURCES.filter((source) => cell.sources[source] && active.has(source));
  const sample = sources.map((source) => cell.sources[source].sample).find(Boolean);
  const marks = sharing.marks.get(markKey(studio.name, cell.period));
  tip.innerHTML = String(html`<div class="strong">${studio.name}</div>
    <div class="t3">${capital(periodLabel(cell.period))}</div>
    ${sources.length
      ? html`<dl>${sources.map((source) => html`<dt>${SOURCE_LABELS[source]}</dt><dd>${filesLabel(cell.sources[source].files)}</dd><dd class="num">${sizeLabel(cell.sources[source].bytes)}</dd>`)}</dl>`
      : ''}
    ${cell.lair ? html`<div class="${classes('ops-status', LAIR_STATUS[cell.lair.status].tone)}">${icon(LAIR_STATUS[cell.lair.status].icon)}${capital(LAIR_STATUS[cell.lair.status].label)}</div>` : ''}
    ${cell.plus ? html`<div class="${classes('ops-status', PLUS_STATUS.tone)}">${icon(PLUS_STATUS.icon)}${capital(PLUS_STATUS.label)}</div>` : ''}
    ${TIERS.filter((tier) => marks?.[tier]).map((tier) => html`<div class="${classes('ops-status', MARK_STATUS[marks[tier].status].tone)}">${icon(MARK_STATUS[marks[tier].status].icon)}Доложить ${TIER_LABELS[tier]}: ${MARK_STATUS[marks[tier].status].label}</div>`)}
    ${sample ? html`<div class="share-file">${sample}</div>` : ''}`);
  tip.hidden = false;
  const left = Math.min(event.clientX + 14, innerWidth - tip.offsetWidth - 10);
  const top = event.clientY + tip.offsetHeight + 24 > innerHeight ? event.clientY - tip.offsetHeight - 12 : event.clientY + 18;
  tip.style.left = `${Math.max(10, left)}px`;
  tip.style.top = `${Math.max(10, top)}px`;
}

document.addEventListener('mousemove', (event) => {
  const button = event.target instanceof Element ? event.target.closest('.share-cell[data-share-month]') : null;
  if (button) showTip(button, event);
  else hideTip();
});

// --- карточка студии -------------------------------------------------------------

function lairCell({ cell, releaseId }) {
  if (!cell.lair && !cell.plus) return html`<span class="t3">в логове нет</span>`;
  const status = cell.lair ? LAIR_STATUS[cell.lair.status] : null;
  return html`<div class="ops-cell">
    ${status ? html`<div class="${classes('ops-status', status.tone)}">${icon(status.icon)}${status.label}</div>` : ''}
    ${cell.plus ? html`<div class="${classes('ops-status', PLUS_STATUS.tone)}">${icon(PLUS_STATUS.icon)}${PLUS_STATUS.label}</div>` : ''}
    ${releaseId ? html`<div><a href="?tab=releases&id=${releaseId}" data-tab-link>открыть релиз</a></div>` : ''}</div>`;
}

/**
 * Откуда брать архив, когда источников у месяца несколько. Видно, пока есть пометка,
 * которую агент ещё не взял: выбор относится к ней.
 */
function sourcePick({ cell, marks }) {
  const sources = SOURCES.filter((source) => cell.sources[source]);
  const open = TIERS.map((tier) => marks?.[tier]).filter((mark) => mark && (mark.status === 'queued' || mark.status === 'failed'));
  if (sources.length < 2 || !open.length) return '';
  const chosen = open[0].source ?? null;
  return html`<div class="share-marks"><span class="t3">Брать из</span>
    <button type="button" class="ops-chip" data-share-pick="" data-share-period="${cell.period}" aria-pressed="${String(chosen === null)}">Самый полный</button>
    ${sources.map((source) => html`<button type="button" class="ops-chip" data-share-pick="${source}" data-share-period="${cell.period}" aria-pressed="${String(chosen === source)}">${SOURCE_LABELS[source]}</button>`)}
  </div>`;
}

/**
 * Куда доложить релиз. Пока агент не взял пометку, это переключатель; дальше — статус,
 * который ведёт агент: метка кнопкой не притворяется.
 */
function markCell({ studio, cell }) {
  if (!Object.keys(cell.sources).length) return '';
  const marks = sharing.marks.get(markKey(studio.name, cell.period));
  // В коллекцию — только если у студии есть канал коллекции, куда Гоблин Шеф может писать.
  const tiers = TIERS.filter((tier) => tier !== 'collection' || hasCollection(studio) || marks?.collection);
  return html`${sourcePick({ cell, marks })}<div class="share-marks"><span class="t3">Доложить</span>
    ${tiers.map((tier) => {
      const mark = marks?.[tier];
      if (mark && mark.status !== 'queued' && mark.status !== 'failed') {
        const status = MARK_STATUS[mark.status];
        return html`<span class="${classes('ops-status', status.tone)}">${icon(status.icon)}${capital(TIER_LABELS[tier])}: ${status.label}</span>`;
      }
      return html`<button type="button" class="ops-chip" data-share-mark="${tier}" data-share-period="${cell.period}" aria-pressed="${String(mark?.status === 'queued')}">${capital(TIER_LABELS[tier])}</button>
        ${mark?.status === 'failed' ? html`<span class="ops-status warn">${icon('circle-alert')}${mark.note ?? 'не вышло'}</span>` : ''}`;
    })}
  </div>`;
}

/**
 * Карточка студии: все её месяцы с источниками и отметкой логова.
 * releases — список из раздела «Релизы»: по нему месяц связывается с карточкой релиза.
 */
export function studioDrawer({ name, month, releases }) {
  const studio = sharing.data?.byName.get(name);
  if (!studio) return null;
  const inSharing = studio.cells.filter((cell) => Object.keys(cell.sources).length).length;
  const uploaded = studio.cells.filter(inLair).length;
  const releaseIds = new Map((releases ?? []).map((release) => [`${release.period}|${release.studio.toLowerCase()}`, release.id]));
  const shown = studio.variants.slice(0, VARIANTS_SHOWN);
  return html`<div class="ops-drawer-head">
      <div class="grow">
        <div class="ops-drawer-title">${studio.name}</div>
        <div class="ops-meta">
          <span>в шеринге ${inSharing} ${plural(inSharing, ['месяц', 'месяца', 'месяцев'])}</span>
          <span>в логове ${uploaded}</span>
        </div>
      </div>
      <button class="ops-btn ghost icon" data-close title="Закрыть (Esc)" aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="ops-drawer-body">
      ${shown.length
        ? html`<div class="ops-hint">В источниках также: ${shown.join(', ')}${studio.variants.length > shown.length ? ` и ещё ${studio.variants.length - shown.length}` : ''}</div>`
        : ''}
      <div class="ops-table cols-share-months">
        <div class="ops-tr ops-thead"><span>Месяц</span><span>Источники</span><span>Логово</span></div>
        ${[...studio.cells].reverse().map((cell) => {
          const sources = SOURCES.filter((source) => cell.sources[source]);
          return html`<div class="${classes('ops-tr', cell.period === month && 'is-selected')}">
            <span class="strong">${capital(periodLabel(cell.period))}</span>
            <div class="ops-cell">
              ${sources.length
                ? sources.map(
                    (source) => html`<div class="share-source-line"><span class="share-source">${SOURCE_LABELS[source]}</span>
                      <span>${filesLabel(cell.sources[source].files)}</span><span class="num t3">${sizeLabel(cell.sources[source].bytes)}</span></div>
                      ${cell.sources[source].sample ? html`<div class="share-file share-sample">${cell.sources[source].sample}</div>` : ''}`,
                  )
                : html`<span class="t3">в источниках нет</span>`}
            </div>
            <div class="ops-cell share-state">
              ${lairCell({ cell, releaseId: [cell.lair?.name, cell.plus?.name].filter(Boolean).map((known) => releaseIds.get(`${cell.period}|${known.toLowerCase()}`)).find(Boolean) ?? null })}
              ${markCell({ studio, cell })}
            </div>
          </div>`;
        })}
      </div>
    </div>`;
}

/** Переключить год или месяц в отборе матрицы. */
export function toggledPeriodFilter({ name, value }) {
  const chosen = new Set((params().get(name) ?? '').split(',').filter(Boolean));
  if (chosen.has(value)) chosen.delete(value);
  else chosen.add(value);
  return chosen.size ? [...chosen].sort().join(',') : null;
}

/** Переключить источник в адресе: в нём хранятся выключенные, чтобы пустой адрес значил «все». */
export function toggledSources(source) {
  const hidden = new Set((params().get('src') ?? '').split(',').filter(Boolean));
  if (hidden.has(source)) hidden.delete(source);
  else hidden.add(source);
  return hidden.size ? [...hidden].join(',') : null;
}
