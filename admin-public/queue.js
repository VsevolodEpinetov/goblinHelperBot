import { ago, classes, clock, duration, fullTime, html, icon } from './ops.js';
import { capital, params, periodLabel, plural } from './format.js';

const STAGE = {
  queued: { label: 'в очереди', tone: 'muted', icon: 'clock' },
  download: { label: 'качается', tone: 'accent', icon: 'hourglass' },
  unpack: { label: 'распаковывается', tone: 'accent', icon: 'hourglass' },
  assemble: { label: 'собирается', tone: 'accent', icon: 'hourglass' },
  built: { label: 'собран', tone: 'ok', icon: 'check' },
  waiting: { label: 'ждёт решения в чате', tone: 'warn', icon: 'send' },
  upload: { label: 'заливается', tone: 'accent', icon: 'upload' },
  uploaded: { label: 'залит', tone: 'ok', icon: 'circle-check' },
  interrupted: { label: 'прервано', tone: 'warn', icon: 'circle-x' },
  failed: { label: 'ошибка', tone: 'danger', icon: 'circle-alert' },
};
const KIND = { download: 'Скачивание', unpack: 'Распаковка', assemble: 'Сборка', upload: 'Заливка' };
const DOING = { download: 'Качает', unpack: 'Распаковывает', assemble: 'Собирает', upload: 'Заливает' };
const CHAIN = ['download', 'unpack', 'assemble', 'upload'];
const ACTIVE = ['download', 'unpack', 'assemble', 'upload'];
const HEALTH = {
  ok: { tone: 'ok', icon: 'circle-check' },
  off: { tone: 'muted', icon: 'minus' },
  bad: { tone: 'danger', icon: 'circle-alert' },
  unknown: { tone: 'muted', icon: 'circle-dashed' },
};
const LANE = {
  catalog: { name: 'Искать новое в источниках', hint: 'раз в сутки обновляет каталог и «Шеринг»' },
  marks: { name: 'Собрать помеченное', hint: 'релизы с пометкой «доложить» из «Шеринга», обычно старые месяцы' },
  ship: { name: 'Залить одобренное', hint: 'то, что одобрили в чате превью или что отвисело три дня; остальных дел не ждёт' },
  collections: { name: 'Коллекции', hint: 'сверяет каналы коллекций и докладывает недостающее' },
  months: { name: 'Собрать новые месяцы', hint: 'текущий и прошлый месяц, по понедельникам' },
};
const SOON_BOOT_MS = 24 * 3600_000;

const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} ГБ` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} МБ`;
const speed = (bytes, seconds) => (seconds >= 1 && bytes > 0 ? `${(bytes / 1024 ** 2 / seconds).toFixed(1).replace('.', ',')} МБ/с` : '—');
const eta = (seconds) => (seconds === null || seconds === undefined ? '—' : seconds < 60 ? 'меньше минуты' : `≈ ${duration(seconds * 1000)}`);
// «в 21:26», но «28.12 03:00»: у другого дня предлог не нужен.
const moment = (iso) => (/^\d\d:\d\d$/.test(clock(iso)) ? `в ${clock(iso)}` : clock(iso));
const spent = (from, to) => duration(Date.parse(to ?? new Date().toISOString()) - Date.parse(from));
const itemId = (item) => `${item.period}|${item.studio}`;
const status = (view, text) => html`<span class="${classes('ops-status', view.tone)}">${icon(view.icon)}${text}</span>`;
const bar = (share) =>
  html`<span class="queue-bar" aria-hidden="true"><span style="width: ${Math.max(0, Math.min(100, share * 100)).toFixed(1)}%"></span></span>`;

// --- шапка: что происходит ----------------------------------------------------

/** Что идёт прямо сейчас: заливка, сборка и до двух скачиваний бывают одновременно. */
const running = (data) => (data.status.mode === 'working' ? data.streams : []);

const WORK = { download: 'скачивание', build: 'сборка', upload: 'заливка' };
const SESSION = {
  'frank-dl-1': 'Скачивание, первая',
  'frank-dl-2': 'Скачивание, вторая',
  'goblin-up-1': 'Заливка, первая',
  'goblin-up-2': 'Заливка, вторая',
  frank: 'Источники, основная',
  goblin: 'Каналы логова, основная',
  'goblin-read': 'Только чтение',
};
// Чем занята сессия: имя скрипта человеку ничего не говорит.
const SCRIPT = {
  download: 'качает релиз',
  upload: 'заливает релиз',
  'archive-posts': 'проверяет, нет ли релиза в архиве',
  'channel-studios': 'сверяет, что уже лежит в канале',
  index: 'ищет новое в источниках',
  photos: 'ищет обложку в источнике',
  clean: 'сверяет канал перед уборкой диска',
  'collections-fill': 'пополняет коллекции',
  'collections-sync': 'сверяет коллекции',
  'collection-edits': 'правит посты коллекций',
  'index-releases': 'обновляет каталог мини-апки',
  'rosters-sync': 'сверяет составы чатов',
  'expel-sync': 'снимает доступ к чатам',
  'create-months': 'проверяет каналы новых месяцев',
  'dress-months': 'оформляет каналы месяцев',
};

const streamView = ({ item, stale }) => ({
  tone: stale ? 'warn' : 'accent',
  icon: stale ? 'circle-alert' : 'hourglass',
  title: `${DOING[item.stage]}: ${item.studio}, ${periodLabel(item.period)}`,
  text: stale
    ? 'Скачивание встало: новых данных нет больше 6 минут. Агент сам переподключится.'
    : `Идёт ${spent(item.since)}.${item.etaSeconds ? ` До готового бандла ${eta(item.etaSeconds)}.` : ''}`,
});

function streamBody({ item }) {
  const share = item.bytes && item.done !== null ? item.done / item.bytes : null;
  return html`${share === null ? '' : html`${bar(share)}<div class="ops-hint">${size(item.done)} из ${size(item.bytes)} · ${Math.round(share * 100)}%${item.stage === 'download' && item.source ? ` · источник ${item.source}` : ''}</div>`}
`;
}

function threadRow({ number, work, stream }, data) {
  const view = stream && data.status.mode === 'working' ? streamView(stream) : null;
  const idle = data.status.mode === 'offline' ? 'неизвестно: ПК молчит' : data.control.paused ? 'на паузе' : 'свободен';
  return html`<div class="${classes('queue-thread', !view && 'is-idle')}">
    <div><div class="strong">Поток ${number}</div><div class="ops-sub">${WORK[work]}</div></div>
    ${view
      ? html`<div class="queue-thread-work"><button class="queue-thread-title" data-open-id="${itemId(stream.item)}">${status(view, view.title)}</button><div class="t2">${view.text}</div>${streamBody(stream)}</div>`
      : html`<div class="t3">${idle}</div>`}
  </div>`;
}

function sessionsBlock(data) {
  const known = data.status.mode !== 'offline' && data.status.mode !== 'unknown';
  return html`<section>
    <div class="ops-row"><h3 class="section-title grow">Сессии Telegram</h3><span class="t3">одну сессию одновременно держит только один процесс</span></div>
    <div class="ops-table cols-parts">
      ${data.sessions.map((session) => html`<div class="ops-tr middle">
        <div class="ops-cell"><div class="strong">${SESSION[session.name] ?? session.name}</div>${SESSION[session.name] ? html`<div class="ops-sub">${session.name}</div>` : ''}</div>
        ${!known ? status(HEALTH.unknown, 'неизвестно: ПК молчит') : session.script ? status({ tone: 'accent', icon: 'hourglass' }, `${SCRIPT[session.script] ?? `занята скриптом ${session.script}`}, ${spent(session.since)}`) : status(HEALTH.off, 'свободна')}
      </div>`)}
    </div>
  </section>`;
}

function headline(data) {
  const { status: machine, control } = data;
  const streams = running(data);
  const paused = control.paused;
  const next = machine.nextRunAt ? `Следующий запуск ${moment(machine.nextRunAt)}.` : '';
  if (machine.mode === 'unknown')
    return { tone: 'muted', icon: 'circle-dashed', title: 'Состояние неизвестно', text: `Сторож на ПК ещё ни разу не вышел на связь.${data.lastSeen ? ` Последняя весть от агента: ${clock(data.lastSeen)}.` : ''}` };
  if (machine.mode === 'offline')
    return { tone: 'danger', icon: 'circle-alert', title: `ПК молчит с ${clock(machine.since)}`, text: 'Он выключен, спит, без интернета или после перезагрузки никто не вошёл в Windows. Гоблин продолжит сам, когда ПК вернётся.' };
  if (streams.length)
    return { tone: 'accent', icon: 'hourglass', title: `Работает: ${streams.length === 1 ? 'занят 1 поток' : `занято ${plural(streams.length, ['поток', 'потока', 'потоков'])}`} из ${data.threads.length}`, text: paused ? 'Пауза включена: доделает начатое и остановится.' : '' };
  if (machine.mode === 'working')
    return { tone: 'accent', icon: 'hourglass', title: data.activity ? `Работает: ${data.activity.label}` : 'Работает: проверяет, что делать дальше', text: machine.since ? `Прогон идёт ${spent(machine.since)}.` : '' };
  if (paused) return { tone: 'warn', icon: 'pause', title: 'На паузе', text: 'Запускается по расписанию, но ничего не берёт, пока не снимешь паузу.' };
  if (machine.mode === 'stopped')
    return { tone: 'warn', icon: 'circle-x', title: 'Остановлен на ПК', text: `Ежечасный запуск отключён в планировщике Windows.${next ? ` ${next}` : ''}` };
  return { tone: 'ok', icon: 'circle-check', title: 'Ждёт следующего запуска', text: next };
}

function chain(run) {
  // Последний проход по шагам: повторная попытка начинается с нового скачивания.
  const from = run.map((step) => step.kind).lastIndexOf('download');
  const last = new Map(run.slice(Math.max(0, from)).map((step) => [step.kind, step]));
  return html`<ol class="queue-chain">
    ${CHAIN.map((kind) => {
      const step = last.get(kind);
      const state = !step ? 'todo' : !step.endedAt ? 'now' : step.interrupted ? 'cut' : step.ok ? 'done' : 'failed';
      const mark = { todo: 'circle-dashed', now: 'hourglass', cut: 'circle-x', done: 'circle-check', failed: 'circle-alert' }[state];
      const note = { todo: '', now: 'идёт', cut: 'прервано', done: step ? spent(step.startedAt, step.endedAt) : '', failed: 'ошибка' }[state];
      return html`<li class="is-${state}">${icon(mark)}<span>${KIND[kind]}</span><span class="t3">${note}</span></li>`;
    })}
  </ol>`;
}

function nowBlock(data, { council }) {
  const view = headline(data);
  const machine = data.status;
  const booted = machine.boot && machine.mode !== 'offline' && Date.now() - Date.parse(machine.boot.at) < SOON_BOOT_MS;
  const cut = data.items.filter((item) => item.stage === 'interrupted' && item.note?.startsWith('ПК перезагрузился'));
  return html`<section class="queue-now">
    <div class="queue-now-head">
      <div class="grow">
        <h2 class="queue-title">${status(view, view.title)}</h2>
        ${view.text ? html`<p class="t2">${view.text}</p>` : ''}
      </div>
      ${council
        ? html`<button class="${classes('ops-btn', data.control.paused && 'primary')}" data-queue-pause="${String(!data.control.paused)}">
            ${icon(data.control.paused ? 'play' : 'pause')}${data.control.paused ? 'Снять с паузы' : 'Пауза'}</button>`
        : ''}
    </div>
    <div class="queue-threads">${data.threads.map((thread) => threadRow(thread, data))}</div>
    ${booted
      ? html`<div class="queue-boot">${icon('refresh-cw')}<div>
          <div>ПК включился ${moment(machine.boot.at)}${machine.boot.reason ? `: ${machine.boot.reason}` : ''}. Гоблин на связи с ${clock(machine.boot.firstSeenAt)}.</div>
          <div class="t2">${cut.length ? `Прервано: ${cut.map((item) => `${item.studio} (${KIND[item.step].toLowerCase()})`).join(', ')}. Продолжит сам при следующем запуске.` : 'Начатых шагов не потеряно.'}</div>
        </div></div>`
      : ''}
  </section>`;
}

function partsBlock(data) {
  const { parts, freeBytes, at } = data.status;
  if (!parts.length) return '';
  return html`<section>
    <div class="ops-row"><h3 class="section-title grow">Что запущено на ПК</h3>
      <span class="t3">проверено ${ago(at)}${freeBytes ? ` · свободно ${size(freeBytes)}` : ''}</span></div>
    <div class="ops-table cols-parts">
      ${parts.map((part) => html`<div class="ops-tr middle">
        <span class="strong">${part.name}</span>
        ${status(HEALTH[part.health], `${part.text}${part.at ? ` ${clock(part.at)}` : ''}`)}
      </div>`)}
    </div>
  </section>`;
}

// --- дела агента ----------------------------------------------------------------

function laneState(key, data) {
  const { items, control, status: machine } = data;
  const names = (list) => `${list.slice(0, 3).map((item) => `${item.studio} (${periodLabel(item.period)})`).join(', ')}${list.length > 3 ? ` и ещё ${list.length - 3}` : ''}`;
  const task = data.tasks?.[key];
  const last = task ? `${clock(task.at)}: ${task.note ?? (task.ok === false ? 'не вышло' : 'готово')}` : null;
  if (key === 'marks') {
    const waiting = items.filter((item) => ['queued', 'interrupted'].includes(item.stage) && !control.rules.some((rule) => rule.rule === 'hold' && itemId(rule) === itemId(item)));
    return waiting.length ? `Ждёт ${plural(waiting.length, ['релиз', 'релиза', 'релизов'])}: ${names(waiting)}` : 'Помеченного нет';
  }
  if (key === 'ship') {
    const ready = items.filter((item) => item.stage === 'built');
    const waiting = items.filter((item) => item.stage === 'waiting');
    return [ready.length && `Собрано: ${names(ready)}`, waiting.length && `ждут решения в чате: ${waiting.length}`].filter(Boolean).join('; ') || 'Заливать нечего';
  }
  if (key === 'months') {
    const weekly = machine.parts.find((part) => part.key === 'weekly');
    return weekly?.health === 'ok' && weekly.at ? `Следующий прогон: ${clock(weekly.at)}` : 'Прогон не запланирован';
  }
  return last ?? 'Ещё не запускалось';
}

/** Заливка идёт отдельным процессом рядом с остальными: места в очереди у неё нет. */
const shipLast = (lanes) => [...lanes.filter((lane) => lane.key !== 'ship'), ...lanes.filter((lane) => lane.key === 'ship')];

function lanesBlock(data, { council }) {
  const { runNow } = data.control;
  const lanes = shipLast(data.control.lanes);
  const reachable = ['working', 'idle'].includes(data.status.mode) && !data.control.paused;
  return html`<section>
    <div class="ops-row"><h3 class="section-title grow">Что он делает и в каком порядке</h3></div>
    <div class="ops-table cols-lanes">
      ${lanes.map((lane, index) => html`<div class="${classes('ops-tr middle', !lane.on && 'is-muted')}">
        <span class="num t3">${lane.key === 'ship' ? icon('upload') : index + 1}</span>
        <div class="ops-cell"><div class="strong" title="${LANE[lane.key].hint}">${LANE[lane.key].name}</div>
          <div class="ops-sub">${lane.on ? laneState(lane.key, data) : 'Выключено: пропускает это дело'}</div></div>
        ${council
          ? html`<div class="queue-lane-actions">
              ${runNow === lane.key
                ? html`<span class="ops-status accent">${icon('clock')}возьмёт в течение пары минут</span><button class="ops-btn sm" data-queue-run="">Отменить</button>`
                : html`<button class="ops-btn sm" data-queue-run="${lane.key}" ${lane.on && reachable ? '' : 'disabled'} title="${reachable ? '' : 'Сейчас агент не запускается'}">${icon('play')}Сделать сейчас</button>`}
              ${lane.key === 'ship' ? html`<span class="t3 queue-beside">отдельно от очереди</span>` : html`<button class="ops-btn ghost icon sm" data-queue-move="${lane.key}" data-by="-1" title="Выше" aria-label="Выше: ${LANE[lane.key].name}" ${index === 0 ? 'disabled' : ''}>${icon('arrow-up')}</button>
              <button class="ops-btn ghost icon sm" data-queue-move="${lane.key}" data-by="1" title="Ниже" aria-label="Ниже: ${LANE[lane.key].name}" ${index === lanes.length - 2 ? 'disabled' : ''}>${icon('arrow-down')}</button>`}
              <button class="queue-switch" role="switch" aria-checked="${String(lane.on)}" data-queue-lane="${lane.key}" aria-label="${LANE[lane.key].name}"><span></span></button>
            </div>`
          : html`<span class="t3">${lane.on ? 'включено' : 'выключено'}</span>`}
      </div>`)}
    </div>
  </section>`;
}

// --- релизы -----------------------------------------------------------------------

const ruleOf = (data, item) => data.control.rules.find((rule) => itemId(rule) === itemId(item))?.rule ?? null;

function releaseRow(item, data) {
  const rule = ruleOf(data, item);
  const step = ['failed', 'interrupted'].includes(item.stage) && item.step ? `, ${KIND[item.step].toLowerCase()}` : '';
  return html`<div class="${classes('ops-tr middle clickable', params().get('id') === itemId(item) && 'is-selected')}" data-open-id="${itemId(item)}">
    <div class="ops-cell"><div class="strong ops-ellipsis">${item.studio}</div>
      ${item.note && item.stage !== 'waiting' ? html`<div class="ops-sub ops-ellipsis" title="${item.note}">${item.note}</div>` : ''}</div>
    <span class="t2">${capital(periodLabel(item.period))}</span>
    <span class="num right">${item.bytes ? size(item.bytes) : ''}</span>
    ${status(STAGE[item.stage], `${STAGE[item.stage].label}${step}`)}
    <span class="num right t3">${rule === 'first' ? 'первым' : rule === 'hold' ? 'отложен' : ['queued', 'interrupted', ...ACTIVE].includes(item.stage) && item.etaSeconds ? eta(item.etaSeconds) : item.since ? clock(item.since) : ''}</span>
  </div>`;
}

function itemsBlock(data) {
  const held = (item) => ruleOf(data, item) === 'hold';
  const first = (item) => (ruleOf(data, item) === 'first' ? 0 : 1);
  const groups = [
    ['Нужен человек', data.items.filter((item) => ['failed', 'waiting'].includes(item.stage) && !held(item))],
    ['В работе и дальше', data.items.filter((item) => [...ACTIVE, 'interrupted', 'built', 'queued'].includes(item.stage) && !held(item)).sort((left, right) => first(left) - first(right))],
    ['Отложено', data.items.filter((item) => held(item) && item.stage !== 'uploaded')],
    ['Залито за две недели', data.items.filter((item) => item.stage === 'uploaded').sort((left, right) => (right.since ?? '').localeCompare(left.since ?? ''))],
  ].filter(([, list]) => list.length);
  if (!groups.length) return html`<div class="ops-empty">${icon('inbox')}Очередь пуста</div>`;
  return groups.map(([title, list]) => html`<section>
    <div class="ops-row"><h3 class="section-title grow">${title} · ${list.length}</h3>
      ${title === 'В работе и дальше' && data.totalEtaSeconds ? html`<span class="t3">собрать всё: ${eta(data.totalEtaSeconds)}</span>` : ''}</div>
    <div class="ops-table cols-queue">${list.map((item) => releaseRow(item, data))}</div>
  </section>`);
}

/** Просьбы «перепроверь сейчас»: показываем, только пока свежие — за последние сутки. */
function rechecksBlock(data) {
  const fresh = (data.rechecks ?? []).filter((recheck) => Date.now() - Date.parse(recheck.requestedAt) < 86400_000);
  if (!fresh.length) return '';
  const state = (recheck) =>
    !recheck.doneAt
      ? status({ tone: 'warn', icon: recheck.takenAt ? 'hourglass' : 'clock' }, recheck.takenAt ? 'проверяет' : 'ждёт агента')
      : recheck.ok ? status(HEALTH.ok, 'готово') : status(HEALTH.bad, 'не вышло');
  return html`<section><h3 class="section-title">Перепроверки</h3>
    <div class="ops-table cols-queue-rechecks">
      ${fresh.map((recheck) => html`<div class="ops-tr middle">
        <div class="ops-cell"><div class="strong ops-ellipsis">${recheck.kind === 'releases' ? `Каналы месяца: ${periodLabel(recheck.subject)}` : `Коллекция ${recheck.label}`}</div>
          ${recheck.note ? html`<div class="ops-sub ops-ellipsis" title="${recheck.note}">${recheck.note}</div>` : ''}</div>
        <span class="num t3">${clock(recheck.requestedAt)}</span>${state(recheck)}
      </div>`)}
    </div></section>`;
}

// --- лента ------------------------------------------------------------------------

const FEED_FILTERS = [['main', 'Главное'], ['problems', 'Проблемы'], ['all', 'Всё, с техническим логом']];

function feedLine(event) {
  const kind = KIND[event.kind]?.toLowerCase();
  const plain = (text, tone = 'muted', mark = 'minus') => ({ text, tone, icon: mark });
  switch (event.type) {
    case 'plan':
      return plain(`План: ${plural(event.items?.length ?? 0, ['релиз', 'релиза', 'релизов'])}`, 'muted', 'scroll-text');
    case 'start':
      return plain(`Начал: ${kind}${event.bytes ? `, ${size(event.bytes)}` : ''}${event.source && event.kind === 'download' ? `, источник ${event.source}` : ''}`, 'accent', 'play');
    case 'end':
      if (event.label === 'interrupted') return plain(`Прервано: ${kind}`, 'warn', 'circle-x');
      return event.ok ? plain(`Готово: ${kind}`, 'ok', 'circle-check') : plain(`Ошибка: ${kind}`, 'danger', 'circle-alert');
    case 'retry': return plain(`Обрыв, пробует снова: ${kind}`, 'warn', 'refresh-cw');
    case 'file': return plain(`Скачан файл ${event.label}${event.bytes ? `, ${size(event.bytes)}` : ''}`, 'muted', 'check');
    case 'review': return plain('Решение в чате превью', 'ok', 'send');
    case 'wait': return plain('Ждёт', 'muted', 'clock');
    case 'task':
      return event.ok === null ? plain(`Начал: ${event.label}`, 'accent', 'play') : event.ok ? plain(`Готово: ${event.label}`, 'ok', 'circle-check') : plain(`Не вышло: ${event.label}`, 'danger', 'circle-alert');
    case 'run': return event.label === 'start' ? plain('Прогон начался', 'accent', 'bot') : plain('Прогон закончился', 'ok', 'bot');
    case 'boot': return plain('ПК включился', 'warn', 'monitor');
    default: return plain(event.label ?? 'Лог', 'muted', 'scroll-text');
  }
}

const dayOf = (iso) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
const timeOf = (iso) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function feedRow(event) {
  const line = feedLine(event);
  return html`<div class="ops-tr">
    <span class="num t3" title="${fullTime(event.at)}">${timeOf(event.at)}</span>
    <div class="ops-cell">${status(line, line.text)}
      ${event.note ? html`<div class="ops-sub">${event.note}</div>` : ''}
      ${event.detail ? html`<details><summary>Подробности</summary><pre class="queue-log">${event.detail}</pre></details>` : ''}</div>
    ${event.studio && event.period
      ? html`<a class="ops-ellipsis queue-link" href="?tab=queue&id=${encodeURIComponent(itemId(event))}" data-tab-link>${event.studio}, ${periodLabel(event.period)}</a>`
      : html`<span></span>`}
  </div>`;
}

function feedView(data) {
  const filter = params().get('feed') ?? 'main';
  const days = Map.groupBy(data.items, (event) => dayOf(event.at));
  return html`<div class="ops-chips" role="group" aria-label="Какие события показать">
      ${FEED_FILTERS.map(([value, label]) => html`<button type="button" class="ops-chip" data-filter="feed" data-value="${value}" aria-pressed="${String(filter === value)}">${label}</button>`)}
    </div>
    ${data.items.length
      ? [...days].map(([day, events]) => html`<section><h3 class="section-title">${day}</h3><div class="ops-table cols-feed">${events.map(feedRow)}</div></section>`)
      : html`<div class="ops-empty">${icon('inbox')}Таких событий нет</div>`}
    ${data.more ? html`<button class="ops-btn" data-queue-older="${data.items.at(-1).at}">Показать раньше</button>` : ''}`;
}

// --- статистика ----------------------------------------------------------------------

function statsView(data) {
  const kinds = data.stats.kinds;
  const total = kinds.reduce((sum, kind) => sum + kind.seconds, 0);
  if (!total) return html`<div class="ops-empty">${icon('chart-column')}Статистика соберётся с первых шагов агента</div>`;
  const sources = data.stats.downloadBySource;
  return html`<section><h3 class="section-title">Куда уходит время · за ${data.stats.days} дней</h3>
    <div class="ops-table cols-queue-stats">
      <div class="ops-tr ops-thead"><span>Шаг</span><span class="right">Шагов</span><span class="right">Время</span><span>Доля</span><span class="right">Скорость</span></div>
      ${kinds.map((kind) => html`<div class="ops-tr middle">
        <span class="strong">${KIND[kind.kind]}</span>
        <span class="num right">${kind.steps}${kind.failed ? html`<span class="ops-sub">ошибок ${kind.failed}</span>` : ''}</span>
        <span class="num right">${kind.seconds ? duration(kind.seconds * 1000) : '—'}</span>
        <span class="queue-share">${bar(kind.seconds / total)}<span class="num t3">${Math.round((kind.seconds / total) * 100)}%</span></span>
        <span class="num right">${speed(kind.bytes, kind.seconds)}</span>
      </div>`)}
    </div></section>
    ${sources.length ? html`<section><h3 class="section-title">Скачивание по источникам</h3>
      <div class="ops-table cols-queue-sources">
        <div class="ops-tr ops-thead"><span>Источник</span><span class="right">Скачиваний</span><span class="right">Объём</span><span class="right">Время</span><span class="right">Скорость</span></div>
        ${sources.map((source) => html`<div class="ops-tr middle"><span class="strong">${source.source}</span><span class="num right">${source.steps}</span><span class="num right">${size(source.bytes)}</span><span class="num right">${duration(source.seconds * 1000)}</span><span class="num right">${speed(source.bytes, source.seconds)}</span></div>`)}
      </div></section>` : ''}`;
}

// --- страница и карточка ------------------------------------------------------------------

const VIEWS = [['now', 'Сейчас'], ['feed', 'Лента'], ['stats', 'Статистика']];
export const queueMode = () => (VIEWS.some(([key]) => key === params().get('view')) ? params().get('view') : 'now');
export const queuePath = () => (queueMode() === 'feed' ? `/api/queue/feed?filter=${params().get('feed') ?? 'main'}` : '/api/queue');
export function queueItemPath(id) {
  const [period, ...studio] = id.split('|');
  return `/api/queue/item?period=${period}&studio=${encodeURIComponent(studio.join('|'))}`;
}

export function queueView(data, options) {
  const mode = queueMode();
  return html`<div class="queue-page">
    <div class="ops-seg" role="group" aria-label="Что показать">
      ${VIEWS.map(([key, label]) => html`<button type="button" data-filter="view" data-value="${key}" aria-pressed="${String(mode === key)}">${label}</button>`)}
    </div>
    ${mode === 'feed' ? feedView(data) : mode === 'stats' ? statsView(data) : html`${nowBlock(data, options)}${sessionsBlock(data)}${lanesBlock(data, options)}${itemsBlock(data)}${partsBlock(data)}${rechecksBlock(data)}`}
  </div>`;
}

function runBlock(run) {
  const state = !run.endedAt ? status({ tone: 'accent', icon: 'hourglass' }, 'идёт') : run.interrupted ? status(STAGE.interrupted, 'прервано') : run.ok ? status(HEALTH.ok, 'готово') : status(STAGE.failed, 'ошибка');
  const seconds = run.endedAt ? (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000 : null;
  const facts = [
    `${clock(run.startedAt)}, ${spent(run.startedAt, run.endedAt)}`,
    run.bytes ? (run.done && !run.ok ? `${size(run.done)} из ${size(run.bytes)}` : size(run.bytes)) : null,
    run.ok && seconds ? speed(run.bytes, seconds) : null,
    run.kind === 'download' && run.source ? `источник ${run.source}` : null,
    run.retries.length ? plural(run.retries.length, ['обрыв связи', 'обрыва связи', 'обрывов связи']) : null,
  ].filter(Boolean);
  return html`<li class="queue-run">
    <div class="ops-row"><span class="strong grow">${KIND[run.kind]}</span>${state}</div>
    <div class="t2">${facts.join(' · ')}</div>
    ${run.note && !run.ok ? html`<div>${run.note}</div>` : ''}
    ${run.files.map((file) => html`<div class="t3 ops-ellipsis">${file.name}${file.bytes ? ` · ${size(file.bytes)}` : ''}</div>`)}
    ${run.detail ? html`<details><summary>Полный текст ошибки</summary><pre class="queue-log">${run.detail}</pre></details>` : ''}
  </li>`;
}

export function queueDrawer(data, { id, council, rule }) {
  const [period, ...rest] = id.split('|');
  const { item } = data;
  const stage = item ? STAGE[item.stage] : null;
  const stopped = item && ['failed', 'interrupted'].includes(item.stage);
  const canMove = item && item.stage !== 'uploaded';
  return html`<div class="ops-drawer-head">
      <div class="grow"><div class="ops-drawer-title">${rest.join('|')}</div>
        <div class="ops-meta"><span>${capital(periodLabel(period))}</span>${item?.bytes ? html`<span>${size(item.bytes)}</span>` : ''}${stage ? status(stage, stage.label) : ''}</div></div>
      <button class="ops-btn ghost icon" data-close title="Закрыть" aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="ops-drawer-body">
      ${item?.note ? html`<p>${item.note}</p>` : ''}
      ${data.runs.length ? chain(data.runs) : ''}
      ${council && canMove
        ? html`<div class="ops-row">
            ${stopped ? html`<button class="ops-btn primary" data-queue-rule="first" data-retry="1">${icon('refresh-cw')}Повторить первым</button>` : ''}
            ${rule === 'first' ? html`<button class="ops-btn" data-queue-rule="">Вернуть в общую очередь</button>` : !stopped ? html`<button class="ops-btn" data-queue-rule="first">${icon('arrow-up')}Сделать первым</button>` : ''}
            ${rule === 'hold' ? html`<button class="ops-btn" data-queue-rule="">${icon('play')}Вернуть в очередь</button>` : html`<button class="ops-btn" data-queue-rule="hold">${icon('pause')}Отложить</button>`}
          </div>`
        : ''}
      <section class="stack"><h3 class="section-title">Что с ним делали</h3>
        ${data.runs.length ? html`<ol class="queue-runs">${data.runs.toReversed().map(runBlock)}</ol>` : html`<div class="t2">Агент его ещё не брал.</div>`}</section>
      ${data.reviews.length
        ? html`<section class="stack"><h3 class="section-title">Чат превью</h3>${data.reviews.toReversed().map((review) => html`<div><span class="num t3">${clock(review.at)}</span> ${review.note}</div>`)}</section>`
        : ''}
      ${data.log.length
        ? html`<details><summary>Технический лог · ${data.log.length}</summary><pre class="queue-log">${data.log.map((line) => `${clock(line.at)}  ${line.note}`).join('\n')}</pre></details>`
        : ''}
    </div>`;
}

// --- действия ------------------------------------------------------------------------------

/** Что отправить на сервер по нажатой кнопке очереди; null — кнопка не наша. */
export function queueAction(target, control) {
  const button = target.closest('[data-queue-pause], [data-queue-run], [data-queue-move], [data-queue-lane], [data-queue-rule]');
  if (!button) return null;
  const { queuePause, queueRun, queueMove, queueLane, queueRule, by, retry } = button.dataset;
  const change = (payload, done) => ({ button, path: '/api/queue/control', payload, done });
  if (queuePause !== undefined)
    return change({ paused: queuePause === 'true' }, queuePause === 'true' ? 'Пауза: начатый шаг агент доделает' : 'Пауза снята');
  if (queueRun !== undefined)
    return change({ runNow: queueRun || null }, queueRun ? 'Передано агенту' : 'Просьба отменена');
  if (queueLane !== undefined)
    return change({ lanes: control.lanes.map((lane) => (lane.key === queueLane ? { ...lane, on: !lane.on } : lane)) }, 'Сохранено');
  if (queueMove !== undefined) {
    const lanes = shipLast(control.lanes);
    const from = lanes.findIndex((lane) => lane.key === queueMove);
    const [moved] = lanes.splice(from, 1);
    lanes.splice(from + Number(by), 0, moved);
    return change({ lanes }, 'Порядок сохранён');
  }
  const [period, ...studio] = params().get('id').split('|');
  return {
    button,
    path: '/api/queue/rule',
    payload: { period, studio: studio.join('|'), rule: queueRule || null, ...(retry ? { retry: true } : {}) },
    done: { first: 'Возьмёт первым', hold: 'Отложен', '': 'Вернулся в общую очередь' }[queueRule],
  };
}
