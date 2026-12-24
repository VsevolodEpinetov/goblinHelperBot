import { html, icon } from './ops.js';
import { capital, periodLabel, plural, userCell } from './format.js';

/** Раздел «Не оплатили»: напоминания об оплате и отсрочки. */

const GENITIVE = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const genitive = (period) => GENITIVE[Number(period.split('_')[1]) - 1];
const monthName = (period) => periodLabel(period).split(' ')[0];
const SHORT_DAY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'Europe/Moscow' });

/** Отсрочка в одно нажатие: месяц, по который человека не трогаем. Повторное нажатие снимает. */
export function deferControl({ userId, until, choices }) {
  return html`<div class="ops-chips" role="group" aria-label="Отсрочка до конца месяца">
    ${choices.map(
      (period) => html`<button type="button" class="ops-chip" data-due-defer="${userId}" data-until="${period}"
        aria-pressed="${String(until === period)}">${genitive(period)}</button>`,
    )}
  </div>`;
}

export const deferText = (period) => `Отсрочка до конца ${genitive(period)}`;

const TRACE = {
  sent: (trace) => html`<span class="ops-status ok">${icon('circle-check')}${SHORT_DAY.format(new Date(trace.at))}</span>`,
  sending: () => html`<span class="ops-status muted">${icon('hourglass')}отправка прервалась</span>`,
  failed: (trace) => html`<span class="ops-status danger">${icon('circle-alert')}не дошло: ${trace.note ?? 'телеграм отказал'}</span>`,
};

function reminderCell(item) {
  if (item.transferPending) return html`<a class="ops-status warn" href="?tab=sbp" data-tab-link>${icon('banknote')}перевод ждёт решения</a>`;
  if (!item.reminders.length) return html`<span class="t3">не писали</span>`;
  return html`<div class="due-traces">${item.reminders.map((trace) => TRACE[trace.status](trace))}</div>`;
}

function reminderHint({ reminders, period }) {
  const ahead = reminders.period !== period ? ` Правило действует с ${genitive(reminders.period)}.` : '';
  if (!reminders.onSale) return html`<span class="ops-status warn">${icon('circle-alert')}У ${genitive(reminders.period)} ещё нет канала: пока его не заведут, бот никому не напишет</span>`;
  return html`<span class="ops-hint">${reminders.on ? 'Бот пишет сам, после полудня по Москве.' : 'Выключено: бот никому не пишет.'}${ahead} Кому дал отсрочку, тому не пишет.</span>`;
}

export function duesView(data) {
  const { reminders, items } = data;
  const deferred = items.filter((item) => item.deferredUntil).length;
  return html`<div class="ops-toolbar">
      <div class="ops-kpis">
        <span class="ops-kpi">Не оплатили ${monthName(data.period)} <b>${items.length}</b></span>
        <span class="ops-kpi">из них с отсрочкой <b>${deferred}</b></span>
      </div>
    </div>
    <div class="ops-group-head">${icon('send')}Напоминания в личку</div>
    <div class="due-plan">
      <div class="due-switch">
        <button type="button" class="queue-switch" role="switch" aria-checked="${String(reminders.on)}" data-due-reminders data-due-now="${reminders.dueNow}" aria-label="Напоминания об оплате"><span></span></button>
        ${reminderHint(data)}
      </div>
      <dl class="due-texts">
        ${reminders.planned.map((planned) => html`<dt>${planned.day} ${genitive(reminders.period)}</dt><dd>${planned.text}</dd>`)}
      </dl>
    </div>
    <div class="ops-group-head">${icon('wallet')}Сидят в группе без ${genitive(data.period)}</div>
    <div class="ops-table cols-dues">
      <div class="ops-tr ops-thead"><span>Кто</span><span>Последний месяц</span><span>Напоминания</span><span>Отсрочка до конца</span></div>
      ${items.length
        ? items.map(
            (item) => html`<div class="ops-tr clickable" data-open-tab="members" data-open-id="${item.userId}">
              ${userCell(item.person)}
              <span class="t2">${item.lastPeriod ? capital(periodLabel(item.lastPeriod)) : 'ни разу не платил'}</span>
              ${reminderCell(item)}
              ${deferControl({ userId: item.userId, until: item.deferredUntil, choices: data.deferChoices })}
            </div>`,
          )
        : html`<div class="ops-empty">${icon('check')}Все, кто в группе, оплатили месяц</div>`}
    </div>`;
}

/** Что спросить перед включением: если срок напоминания уже идёт, письма уйдут сразу. */
export const switchOnQuestion = (count) =>
  count
    ? `Включить напоминания? Срок уже подошёл: в ближайшие десять минут бот напишет ${plural(count, ['человеку', 'людям', 'людям'])}.`
    : 'Включить напоминания? Бот начнёт писать в дни из списка. Сегодня никому ничего не уйдёт.';
