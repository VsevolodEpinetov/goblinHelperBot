import { ago, classes, clock, duration, html, icon } from './ops.js';
import { capital, periodLabel } from './format.js';

const STAGE = {
  queued: { label: 'в очереди', tone: '', icon: 'clock' },
  download: { label: 'качается', tone: 'warn', icon: 'hourglass' },
  unpack: { label: 'распаковка', tone: 'warn', icon: 'hourglass' },
  assemble: { label: 'сборка', tone: 'warn', icon: 'hourglass' },
  built: { label: 'собран', tone: 'ok', icon: 'check' },
  waiting: { label: 'ждёт решения', tone: '', icon: 'send' },
  upload: { label: 'заливается', tone: 'warn', icon: 'upload' },
  uploaded: { label: 'залит', tone: 'ok', icon: 'circle-check' },
  failed: { label: 'ошибка', tone: 'danger', icon: 'circle-alert' },
};
const KIND = { download: 'Скачивание', unpack: 'Распаковка', assemble: 'Сборка бандла', upload: 'Заливка' };
const CURRENT_STEP = { download: 'Качает', unpack: 'Распаковывает', assemble: 'Собирает бандл', upload: 'Заливает' };

const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} ГБ` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} МБ`;
const speed = (bytes, seconds) => (seconds >= 1 && bytes > 0 ? `${(bytes / 1024 ** 2 / seconds).toFixed(1)} МБ/с` : '—');
const eta = (seconds) => (seconds === null || seconds === undefined ? '—' : seconds < 60 ? 'меньше минуты' : `≈ ${duration(seconds * 1000)}`);

function stageBadge(item) {
  const stage = STAGE[item.stage];
  return html`<span class="${classes('ops-status', stage.tone)}">${icon(stage.icon)}${stage.label}</span>`;
}

function bar(share) {
  return html`<span class="queue-bar" aria-hidden="true"><span style="width: ${Math.max(0, Math.min(100, share * 100)).toFixed(1)}%"></span></span>`;
}

function currentBlock(data) {
  const item = data.current;
  if (!item) {
    return html`<div class="queue-now">
      <div class="t2">Агент сейчас ничего не качает и не собирает.</div>
      <div class="ops-hint">${data.lastSeen ? `Последние вести от него ${ago(data.lastSeen)}, в ${clock(data.lastSeen)}.` : 'Вестей от агента ещё не было: журнал шагов появится с его следующим прогоном.'}</div>
    </div>`;
  }
  const share = item.stage === 'download' && item.bytes ? (item.done ?? 0) / item.bytes : null;
  return html`<div class="queue-now">
    <div class="ops-row">
      <span class="strong grow">${CURRENT_STEP[item.stage]}: ${item.studio}, ${periodLabel(item.period)}</span>
      ${data.stale
        ? html`<span class="ops-status danger">${icon('circle-alert')}нет вестей больше 20 минут</span>`
        : html`<span class="t3">идёт ${duration(Date.now() - Date.parse(item.since))}</span>`}
    </div>
    ${share === null
      ? ''
      : html`${bar(share)}
        <div class="ops-hint">скачано ${size(item.done ?? 0)} из ${size(item.bytes)} · ${Math.round(share * 100)}%${item.source ? ` · источник ${item.source}` : ''}</div>`}
    <div class="ops-hint">До готового бандла: ${eta(item.etaSeconds)}${data.stale ? '. Похоже, процесс агента оборвался: проверь его на машине.' : ''}</div>
  </div>`;
}

function itemsBlock(data) {
  const open = data.items.filter((item) => item.stage !== 'uploaded');
  const done = data.items.filter((item) => item.stage === 'uploaded');
  if (!data.items.length) return html`<div class="ops-empty">${icon('inbox')}Очередь пуста</div>`;
  return html`<div class="ops-row">
      <h3 class="section-title grow">Очередь · ${open.length}</h3>
      ${data.totalEtaSeconds ? html`<span class="t3">собрать всё: ${eta(data.totalEtaSeconds)}</span>` : ''}
    </div>
    <div class="ops-table cols-queue">
      <div class="ops-tr ops-thead"><span>Месяц</span><span>Студия</span><span>Источник</span><span class="right">Объём</span><span>Этап</span><span class="right">До бандла</span></div>
      ${[...open, ...done].map(
        (item) => html`<div class="${classes('ops-tr middle', item.stage === 'failed' && 'is-attn')}">
          <span class="t2">${capital(periodLabel(item.period))}</span>
          <div class="ops-cell"><div class="strong ops-ellipsis">${item.studio}</div>
            ${item.note ? html`<div class="ops-sub ops-ellipsis" title="${item.note}">${item.note}</div>` : ''}</div>
          <span class="t3">${item.source ?? ''}</span>
          <span class="num right">${item.bytes ? size(item.bytes) : ''}</span>
          <span>${stageBadge(item)}</span>
          <span class="num right t3">${['queued', 'download', 'unpack', 'assemble'].includes(item.stage) ? eta(item.etaSeconds) : ''}</span>
        </div>`,
      )}
    </div>`;
}

function statsBlock(data) {
  const kinds = data.stats.kinds;
  const total = kinds.reduce((sum, kind) => sum + kind.seconds, 0);
  if (!total) {
    return html`<h3 class="section-title">Куда уходит время</h3>
      <div class="ops-hint">Статистика соберётся с первых шагов, которые агент запишет.</div>`;
  }
  const sources = data.stats.downloadBySource;
  return html`<h3 class="section-title">Куда уходит время · за ${data.stats.days} дней</h3>
    <div class="ops-table cols-queue-stats">
      <div class="ops-tr ops-thead"><span>Шаг</span><span class="right">Шагов</span><span class="right">Время</span><span>Доля</span><span class="right">Скорость</span></div>
      ${kinds.map(
        (kind) => html`<div class="ops-tr middle">
          <span class="strong">${KIND[kind.kind]}</span>
          <span class="num right">${kind.steps}${kind.failed ? html`<span class="ops-sub">ошибок ${kind.failed}</span>` : ''}</span>
          <span class="num right">${kind.seconds ? duration(kind.seconds * 1000) : '—'}</span>
          <span class="queue-share">${bar(kind.seconds / total)}<span class="num t3">${Math.round((kind.seconds / total) * 100)}%</span></span>
          <span class="num right">${speed(kind.bytes, kind.seconds)}</span>
        </div>`,
      )}
    </div>
    ${sources.length
      ? html`<h3 class="section-title">Скачивание по источникам</h3>
        <div class="ops-table cols-queue-sources">
          <div class="ops-tr ops-thead"><span>Источник</span><span class="right">Скачиваний</span><span class="right">Объём</span><span class="right">Время</span><span class="right">Скорость</span></div>
          ${sources.map(
            (source) => html`<div class="ops-tr middle">
              <span class="strong">${source.source}</span>
              <span class="num right">${source.steps}</span>
              <span class="num right">${size(source.bytes)}</span>
              <span class="num right">${duration(source.seconds * 1000)}</span>
              <span class="num right">${speed(source.bytes, source.seconds)}</span>
            </div>`,
          )}
        </div>`
      : ''}`;
}

const RECHECK_STATE = (recheck) =>
  !recheck.doneAt
    ? recheck.takenAt
      ? html`<span class="ops-status warn">${icon('hourglass')}проверяет</span>`
      : html`<span class="ops-status">${icon('clock')}ждёт агента</span>`
    : recheck.ok
      ? html`<span class="ops-status ok">${icon('check')}готово</span>`
      : html`<span class="ops-status danger">${icon('circle-alert')}не вышло</span>`;

/** Просьбы «перепроверь сейчас»: показываем, только пока свежие — за последние сутки. */
function rechecksBlock(data) {
  const fresh = (data.rechecks ?? []).filter((recheck) => Date.now() - Date.parse(recheck.requestedAt) < 86400_000);
  if (!fresh.length) return '';
  return html`<h3 class="section-title">Перепроверки</h3>
    <div class="ops-table cols-queue-rechecks">
      <div class="ops-tr ops-thead"><span>Что</span><span>Попросили</span><span>Итог</span></div>
      ${fresh.map(
        (recheck) => html`<div class="ops-tr middle">
          <div class="ops-cell"><div class="strong ops-ellipsis">${recheck.kind === 'releases' ? `Каналы месяца: ${periodLabel(recheck.subject)}` : `Коллекция ${recheck.label}`}</div>
            ${recheck.note ? html`<div class="ops-sub ops-ellipsis" title="${recheck.note}">${recheck.note}</div>` : ''}</div>
          <span class="num t3">${clock(recheck.requestedAt)}</span>
          <span>${RECHECK_STATE(recheck)}</span>
        </div>`,
      )}
    </div>`;
}

export function queueView(data) {
  return html`<div class="queue-page stack">
    ${currentBlock(data)}
    ${rechecksBlock(data)}
    ${itemsBlock(data)}
    ${statsBlock(data)}
  </div>`;
}
