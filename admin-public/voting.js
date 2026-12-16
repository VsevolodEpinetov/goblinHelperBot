import { classes, fullTime, html, icon, number } from './ops.js';
import { capital, periodLabel, periodShift, plural } from './format.js';
import { loadSharing, sharing } from './sharing.js';

/**
 * Раздел «Голосования»: кандидаты → телеграм-опросы → итоги → план месяца.
 * План месяца заменил лист таблицы «БГ»: агент берёт студии оттуда и сам ставит статусы.
 *
 * Имена кандидатов сверяются со снимком шеринга прямо здесь: снимок браузер уже умеет
 * грузить, а серверу разжимать его не по памяти. Студию, которой в шеринге нет, видно
 * сразу — заливать её агенту будет не из чего.
 */

const ROUND_STATUS = {
  open: { label: 'идёт', tone: 'warn', icon: 'hourglass' },
  counting: { label: 'подсчёт', tone: 'warn', icon: 'hourglass' },
  approved: { label: 'утверждено', tone: 'ok', icon: 'circle-check' },
};
const PLAN_STATUS = {
  planned: { label: 'в плане', tone: '', icon: 'clock' },
  waiting: { label: 'ждём', tone: '', icon: 'clock' },
  available: { label: 'есть в источниках', tone: '', icon: 'inbox' },
  uploaded: { label: 'залит', tone: 'ok', icon: 'circle-check' },
  flawed: { label: 'залит с косяками', tone: 'warn', icon: 'circle-alert' },
  missing: { label: 'нет в источниках', tone: 'danger', icon: 'circle-alert' },
};
const ORIGIN = { vote: 'голосование', manual: 'вручную', sheet: 'из таблицы' };
const LIST = { core: 'основной список', chat: 'из чата' };
const RECENT_MONTHS = 12;

/** Выбор человека при подсчёте: берём ли студию и под каким именем она уйдёт в план. */
export const picks = { period: null, chosen: new Map() };

// --- сверка с шерингом ------------------------------------------------------------

const squash = (name) => String(name).toLowerCase().replace(/[^a-z0-9а-яё]/g, '');
let index = null;

function sharingIndex() {
  if (sharing.status === 'idle') loadSharing().catch(() => undefined);
  if (!sharing.data) return null;
  if (index?.data === sharing.data) return index;
  const byName = new Map();
  const byVariant = new Map();
  for (const studio of sharing.data.studios) {
    byName.set(squash(studio.name), studio);
    for (const variant of studio.variants) {
      const key = squash(variant);
      if (!byVariant.has(key)) byVariant.set(key, new Set());
      byVariant.get(key).add(studio);
    }
  }
  index = { data: sharing.data, byName, byVariant };
  return index;
}

/**
 * Студия шеринга для имени из голосования. Написание из вариантов засчитываем, только
 * если оно ведёт к одной студии: `TPGEO` встречается в обеих линейках, и выбрать за
 * человека нельзя.
 */
export function matchStudio(name) {
  const found = sharingIndex();
  if (!found) return { state: 'loading' };
  const key = squash(name);
  const exact = found.byName.get(key);
  if (exact) return { state: 'found', studio: exact };
  const variants = [...(found.byVariant.get(key) ?? [])];
  if (variants.length === 1) return { state: 'found', studio: variants[0] };
  if (variants.length > 1) return { state: 'ambiguous', names: variants.map((studio) => studio.name) };
  return { state: 'missing' };
}

function recentMonths(studio, period) {
  let count = 0;
  for (let shift = 0; shift < RECENT_MONTHS; shift += 1) {
    const cell = studio.cells[periodShift(period, -shift)];
    if (cell && Object.keys(cell).length) count += 1;
  }
  return count;
}

function sharingBadge({ name, period }) {
  const match = matchStudio(name);
  if (match.state === 'loading') return html`<span class="t3">сверяю…</span>`;
  if (match.state === 'missing') return html`<span class="ops-status danger">${icon('circle-alert')}нет в шеринге</span>`;
  if (match.state === 'ambiguous') {
    return html`<span class="ops-status warn" title="${match.names.join(', ')}">${icon('circle-alert')}неясно: ${match.names.length} студии</span>`;
  }
  const months = recentMonths(match.studio, period);
  const renamed = squash(match.studio.name) !== squash(name);
  const last = Object.keys(match.studio.cells).sort().at(-1);
  // За год пусто — важнее, когда релиз был в последний раз, чем голый ноль.
  const label = months || !last ? `${months} из ${RECENT_MONTHS} мес.` : `последний релиз: ${periodLabel(last)}`;
  return html`<span class="ops-cell"><span class="${months ? 't2' : 't3'}">${label}</span>
    ${renamed ? html`<span class="ops-sub">в шеринге: ${match.studio.name}</span>` : ''}</span>`;
}

const missingCount = (names) => names.filter((name) => matchStudio(name).state === 'missing').length;
/** Нет в шеринге — наверх: о них решают в первую очередь. */
const missingFirst = (names) => (left, right) =>
  Number(matchStudio(names(right)).state === 'missing') - Number(matchStudio(names(left)).state === 'missing');

// --- блоки ------------------------------------------------------------------------

function monthPicker(data) {
  return html`<div class="ops-row voting-month">
    <label class="ops-label" for="voting-month">Месяц</label>
    <input id="voting-month" class="ops-input" type="month" value="${data.period.replace('_', '-')}">
    ${data.rounds.length
      ? html`<span class="t3">голосования: ${data.rounds.slice(0, 6).map((round) => periodLabel(round.period)).join(', ')}</span>`
      : ''}
  </div>`;
}

function roundBlock(data, runsPolls) {
  const round = data.round;
  const title = `Голосование за ${periodLabel(data.period)}`;
  if (!round) {
    return html`<div class="voting-head">
      <div class="ops-row"><h3 class="section-title grow">${title}</h3><span class="ops-status">${icon('circle-dashed')}не запускали</span></div>
      <div class="ops-hint">Кандидатов ${data.candidates.length}. Опросы уйдут в тему опросов общего чата, по девять студий в каждом.</div>
      ${runsPolls
        ? html`<div class="ops-row"><button class="ops-btn primary" data-voting="launch" ${data.candidates.length ? '' : 'disabled'}>${icon('send')}Запустить голосование</button></div>`
        : html`<div class="ops-hint">Запускает ведущий опросов (роль adminPolls).</div>`}
    </div>`;
  }
  const status = ROUND_STATUS[round.status];
  const facts = [
    `запущено ${fullTime(round.openedAt)}`,
    `проголосовало ${number(round.voters)}`,
    `опросов ${round.polls}`,
    round.members !== null ? `участников ${number(round.members)} → победителей ${round.winners}` : null,
  ].filter(Boolean);
  const chosen = [...picks.chosen.values()].filter((pick) => pick.on).length;
  return html`<div class="voting-head">
    <div class="ops-row"><h3 class="section-title grow">${title}</h3>
      <span class="${classes('ops-status', status.tone)}">${icon(status.icon)}${status.label}</span></div>
    <div class="ops-hint">${capital(facts.join(' · '))}${round.link ? html` · <a href="${round.link}" target="_blank" rel="noopener">опросы в чате</a>` : ''}</div>
    ${round.status === 'counting'
      ? html`<div class="ops-hint">Галочки стоят у первых ${round.winners} по голосам: половина участников, но не меньше пятидесяти. Ничья на границе проходит целиком.</div>`
      : ''}
    ${runsPolls && round.status === 'open' ? html`<div class="ops-row"><button class="ops-btn" data-voting="close">${icon('flag')}Закрыть голосование</button></div>` : ''}
    ${runsPolls && round.status === 'counting'
      ? html`<div class="ops-row"><button class="ops-btn primary" data-voting="approve" ${chosen ? '' : 'disabled'}>${icon('check')}Утвердить: в план ${plural(chosen, ['студия', 'студии', 'студий'])}</button></div>`
      : ''}
    ${!runsPolls && round.status !== 'approved' ? html`<div class="ops-hint">Закрывает и утверждает ведущий опросов (роль adminPolls).</div>` : ''}
  </div>`;
}

function candidatesBlock(data, runsPolls) {
  const names = data.candidates.map((row) => row.name);
  const missing = missingCount(names);
  const rows = [...data.candidates].sort(missingFirst((row) => row.name));
  return html`<div class="ops-row"><h3 class="section-title grow">Кандидаты · ${rows.length}</h3>
      ${missing ? html`<span class="ops-status danger">${icon('circle-alert')}нет в шеринге: ${missing}</span>` : ''}</div>
    ${runsPolls
      ? html`<form class="ops-row voting-add" data-voting-form="candidate">
          <input class="ops-input grow" name="name" placeholder="Студия — как её увидят в опросе" maxlength="200" autocomplete="off">
          <button class="ops-btn">${icon('plus')}Добавить</button></form>`
      : ''}
    ${rows.length
      ? html`<div class="ops-table cols-voting-candidates">
          <div class="ops-tr ops-thead"><span>Студия</span><span>Откуда</span><span>Шеринг</span><span></span></div>
          ${rows.map(
            (row) => html`<div class="${classes('ops-tr middle', matchStudio(row.name).state === 'missing' && 'is-attn')}">
              <span class="strong ops-ellipsis">${row.name}</span>
              <span class="t3">${LIST[row.list]}</span>
              ${sharingBadge({ name: row.name, period: data.period })}
              <span class="right">${runsPolls ? html`<button class="ops-btn ghost sm" data-voting-remove="${row.name}">Убрать</button>` : ''}</span>
            </div>`,
          )}
        </div>`
      : html`<div class="ops-empty">${icon('inbox')}Кандидатов нет: их добавляют «+» в ответ на пост студии в чате или здесь</div>`}`;
}

/** При первом показе подсчёта галочки ставятся по правилу, имя для плана — из шеринга. */
function syncPicks(data) {
  if (picks.period === data.period && picks.chosen.size) return;
  picks.period = data.period;
  picks.chosen = new Map();
  for (const row of data.round.tally) {
    const match = matchStudio(row.studio);
    if (match.state === 'loading') return void (picks.period = null);
    picks.chosen.set(row.studio, { on: row.proposed, as: match.state === 'found' ? match.studio.name : row.studio });
  }
}

function tallyBlock(data, runsPolls) {
  const round = data.round;
  const counting = round.status === 'counting';
  const names = round.tally.map((row) => row.studio);
  const missing = missingCount(names);
  return html`<div class="ops-row"><h3 class="section-title grow">Итоги · ${round.tally.length}</h3>
      ${missing ? html`<span class="ops-status danger">${icon('circle-alert')}нет в шеринге: ${missing}</span>` : ''}</div>
    <div class="${classes('ops-table', counting ? 'cols-voting-count' : 'cols-voting-tally')}">
      <div class="ops-tr ops-thead"><span class="right">#</span><span>Студия</span><span class="right">Голосов</span><span>Шеринг</span>
        ${counting ? html`<span>В план под именем</span><span>Берём</span>` : ''}</div>
      ${round.tally.map((row, position) => {
        const pick = picks.chosen.get(row.studio);
        return html`<div class="${classes('ops-tr middle', matchStudio(row.studio).state === 'missing' && 'is-attn')}">
          <span class="num right t3">${position + 1}</span>
          <span class="strong ops-ellipsis">${row.studio}</span>
          <span class="num right">${row.votes}</span>
          ${sharingBadge({ name: row.studio, period: data.period })}
          ${counting
            ? html`<input class="ops-input sm" data-voting-as="${row.studio}" value="${pick?.as ?? row.studio}" maxlength="200" ${runsPolls ? '' : 'disabled'}>
              <button class="ops-chip" data-voting-pick="${row.studio}" aria-pressed="${pick?.on ? 'true' : 'false'}" ${runsPolls ? '' : 'disabled'}>${pick?.on ? 'берём' : 'не берём'}</button>`
            : ''}
        </div>`;
      })}
    </div>`;
}

function planBlock(data) {
  const plan = data.plan;
  const rows = [...plan.rows].sort(missingFirst((row) => row.studio));
  const missing = missingCount(rows.map((row) => row.studio));
  const planned = new Set(plan.rows.map((row) => squash(row.studio)));
  const extraMarks = plan.marks.filter((mark) => mark.tier === 'regular' && !planned.has(squash(mark.studio)));
  const done = plan.rows.filter((row) => row.status === 'uploaded' || row.status === 'flawed').length;
  return html`<div class="ops-row"><h3 class="section-title grow">План месяца · залито ${done} из ${plan.rows.length}</h3>
      ${missing ? html`<span class="ops-status danger">${icon('circle-alert')}нет в шеринге: ${missing}</span>` : ''}</div>
    <div class="ops-hint">Отсюда агент берёт студии месяца и сам ставит статусы по факту канала.</div>
    <form class="ops-row voting-add" data-voting-form="plan">
      <input class="ops-input grow" name="studio" placeholder="Добавить студию в план руками" maxlength="200" autocomplete="off">
      <button class="ops-btn">${icon('plus')}В план</button></form>
    ${rows.length
      ? html`<div class="ops-table cols-voting-plan">
          <div class="ops-tr ops-thead"><span>Студия</span><span>Откуда</span><span>Шеринг</span><span>Ответственный</span><span>Статус</span><span></span></div>
          ${rows.map((row) => {
            const status = PLAN_STATUS[row.status];
            const locked = row.status === 'uploaded' || row.status === 'flawed';
            return html`<div class="${classes('ops-tr middle', matchStudio(row.studio).state === 'missing' && 'is-attn')}">
              <div class="ops-cell"><span class="strong ops-ellipsis">${row.studio}</span>
                ${row.note ? html`<span class="ops-sub ops-ellipsis" title="${row.note}">${row.note}</span>` : ''}</div>
              <span class="t3">${ORIGIN[row.origin]}${row.votes !== null ? `, ${row.votes} гол.` : ''}</span>
              ${sharingBadge({ name: row.studio, period: data.period })}
              <input class="ops-input sm" data-plan-responsible="${row.id}" value="${row.responsible}" maxlength="100">
              <span class="${classes('ops-status', status.tone)}">${icon(status.icon)}${status.label}</span>
              <span class="right">${row.status === 'uploaded'
                ? html`<button class="ops-btn ghost sm" data-plan-flawed="${row.id}" title="Залит, но с ошибками в бандле">С косяками</button>`
                : row.status === 'flawed'
                  ? html`<button class="ops-btn ghost sm" data-plan-fixed="${row.id}">Исправлено</button>`
                  : ''}
                ${locked ? '' : html`<button class="ops-btn ghost sm" data-plan-remove="${row.id}" data-plan-name="${row.studio}">Убрать</button>`}</span>
            </div>`;
          })}
        </div>`
      : html`<div class="ops-empty">${icon('inbox')}Плана на ${periodLabel(data.period)} ещё нет: он появится после утверждения итогов</div>`}
    ${extraMarks.length
      ? html`<div class="ops-hint">Ещё помечены в шеринге «в обычный»: ${extraMarks.map((mark) => mark.studio).join(', ')}. Агент льёт их наравне с планом.</div>`
      : ''}`;
}

export function votingView(data, { runsPolls }) {
  const round = data.round;
  // Галочки нужны раньше шапки: кнопка утверждения в ней считает выбранных.
  if (round?.status === 'counting') syncPicks(data);
  return html`<div class="voting-page stack">
    ${monthPicker(data)}
    <section class="voting-card">${roundBlock(data, runsPolls)}</section>
    ${round && round.status !== 'approved'
      ? html`<section class="voting-card">${tallyBlock(data, runsPolls)}</section>`
      : !round
        ? html`<section class="voting-card">${candidatesBlock(data, runsPolls)}</section>`
        : ''}
    <section class="voting-card">${planBlock(data)}</section>
  </div>`;
}

/** Победители для утверждения из галочек и имён. */
export const chosenWinners = () =>
  [...picks.chosen.entries()].filter(([, pick]) => pick.on).map(([studio, pick]) => ({ studio, as: pick.as }));
