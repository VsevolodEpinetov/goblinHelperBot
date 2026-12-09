const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const THEME_KEY = 'ops-theme';
const THEMES = [
  ['light', 'sun', 'Светлая'],
  ['dark', 'moon', 'Тёмная'],
  ['system', 'monitor', 'Как в системе'],
];
const CLOCK = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' });
const FULL = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'medium' });
const NUMBER = new Intl.NumberFormat('ru-RU');
const COPIED_MS = 1200;

class Markup {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

export const raw = (text) => new Markup(String(text));

function interpolate(value) {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(interpolate).join('');
  return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

export function html(strings, ...values) {
  return raw(
    strings.reduce((markup, part, index) => markup + interpolate(values[index - 1]) + part),
  );
}

export const icon = (name) =>
  raw(`<i aria-hidden="true"><svg><use href="#i-${name}"></use></svg></i>`);

fetch('/icons.svg')
  .then((response) => response.text())
  .then((sprite) => document.body.insertAdjacentHTML('afterbegin', sprite));

export const classes = (...names) => names.filter(Boolean).join(' ');

const shownMarkup = new WeakMap();

export function patch(element, markup) {
  const text = String(markup);
  if (shownMarkup.get(element) === text) return;
  element.innerHTML = text;
  shownMarkup.set(element, text);
}

function elementFrom(markup) {
  const template = document.createElement('template');
  template.innerHTML = markup.trim();
  return template.content.firstElementChild;
}

export function patchChildren(container, items) {
  const existing = new Map([...container.children].map((child) => [child.dataset.key, child]));
  items.forEach(({ key, markup }, index) => {
    const text = String(markup);
    let node = existing.get(key);
    existing.delete(key);
    if (!node || shownMarkup.get(node) !== text) {
      node?.remove();
      node = elementFrom(text);
      node.dataset.key = key;
      shownMarkup.set(node, text);
    }
    const anchor = container.children[index] ?? null;
    if (anchor !== node) container.insertBefore(node, anchor);
  });
  for (const stale of existing.values()) stale.remove();
}

export function keepFocus(update) {
  const focusKey = document.activeElement?.dataset?.focus;
  update();
  if (focusKey && document.activeElement === document.body) {
    document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
  }
}

export function poll(url, { everyMs = 4000, lostAfter = 3, onData, onConnection }) {
  let failures = 0;
  let lastOkAt = null;
  let timer = null;
  let running = null;
  let queued = null;

  async function run() {
    clearTimeout(timer);
    let data = null;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = await response.json();
      failures = 0;
      lastOkAt = new Date();
    } catch {
      failures += 1;
    }
    timer = setTimeout(tick, everyMs);
    onConnection({ lost: failures >= lostAfter, lastOkAt });
    if (data) onData(data);
  }

  function tick() {
    if (running) {
      queued ??= running.then(() => {
        queued = null;
        return tick();
      });
      return queued;
    }
    running = run().finally(() => {
      running = null;
    });
    return running;
  }

  tick();
  return tick;
}

export async function send(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.ok !== false) return { ok: true, result };
    return { ok: false, error: result.reason ?? result.error ?? `ответ ${response.status}` };
  } catch {
    return { ok: false, error: 'нет связи с сервером' };
  }
}

export async function whileBusy(control, work) {
  if (control.getAttribute('aria-busy') === 'true') return undefined;
  control.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    control.removeAttribute('aria-busy');
  }
}

export function clockParts(iso) {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return { time: CLOCK.format(date), day: today ? null : DAY.format(date) };
}

export function clock(iso) {
  if (!iso) return '—';
  const { time, day } = clockParts(iso);
  return day ? `${day} ${time}` : time;
}

export const fullTime = (iso) => (iso ? FULL.format(new Date(iso)) : '');

export function duration(milliseconds) {
  const minutes = Math.max(Math.round(milliseconds / 60_000), 0);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч ${String(minutes % 60).padStart(2, '0')} мин`;
  return `${Math.floor(hours / 24)} дн`;
}

export const ago = (iso) => `${duration(Date.now() - Date.parse(iso))} назад`;

export const number = (value) => NUMBER.format(value);

function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function applyTheme(choice) {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {}
  if (choice === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
}

export function themeSwitch() {
  const current = storedTheme() ?? 'system';
  return html`<div class="ops-seg" role="group" aria-label="Тема">
    ${THEMES.map(
      ([value, iconName, label]) =>
        html`<button
          type="button"
          data-theme-choice="${value}"
          aria-pressed="${String(value === current)}"
          title="${label}"
          aria-label="${label}"
        >
          ${icon(iconName)}
        </button>`,
    )}
  </div>`;
}

export function confirmDialog({ text, confirmLabel, cancelLabel }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ops-modal';
  dialog.innerHTML = String(html`<div class="ops-modal-body">${text}</div>
    <form method="dialog" class="ops-modal-foot">
      <button class="ops-btn" value="cancel">${cancelLabel}</button>
      <button class="ops-btn primary" value="confirm">${confirmLabel}</button>
    </form>`);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        resolve(dialog.returnValue === 'confirm');
        dialog.remove();
      },
      { once: true },
    );
  });
}

export function searchSelect({ options, value, placeholder, disabled = false, onChange }) {
  const root = document.createElement('div');
  root.className = 'ops-select';
  root.innerHTML = String(html`<label class="ops-input">
      ${icon('search')}
      <input
        type="text"
        role="combobox"
        aria-expanded="false"
        aria-autocomplete="list"
        autocomplete="off"
        spellcheck="false"
        placeholder="${placeholder}"
      />
      ${icon('chevron-down')}
    </label>
    <div class="ops-pop" role="listbox" hidden></div>`);
  const input = root.querySelector('input');
  const pop = root.querySelector('.ops-pop');
  input.disabled = disabled;
  let selected = value;
  let matches = [];
  let active = 0;

  const describe = (option) => [option.label, option.hint].filter(Boolean).join(' · ');
  const close = () => {
    pop.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    const current = options.find((option) => option.value === selected);
    input.value = current ? describe(current) : '';
  };
  const renderOptions = () => {
    pop.innerHTML = String(
      matches.length
        ? html`${matches.map(
            (option, optionIndex) =>
              html`<div
                class="ops-opt"
                role="option"
                data-option-index="${optionIndex}"
                aria-selected="${String(optionIndex === active)}"
              >
                <span class="${option.mono ? 'mono strong' : ''}">${option.label}</span>
                ${option.hint ? html`<span class="t3">${option.hint}</span>` : ''}
                ${option.value === selected ? icon('check') : ''}
              </div>`,
          )}`
        : html`<div class="ops-opt t3">Ничего не нашлось</div>`,
    );
    pop.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const open = (query) => {
    const needle = query.trim().toLowerCase();
    matches = options.filter((option) => describe(option).toLowerCase().includes(needle));
    active = Math.max(
      matches.findIndex((option) => option.value === selected),
      0,
    );
    renderOptions();
    pop.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const choose = (option) => {
    selected = option.value;
    close();
    input.blur();
    onChange(option.value);
  };

  input.addEventListener('focus', () => {
    open('');
    input.select();
  });
  input.addEventListener('input', () => open(input.value));
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (pop.hidden) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      input.blur();
    }
    if (matches.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      renderOptions();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(matches[active]);
    }
  });
  pop.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const optionNode = event.target.closest('[data-option-index]');
    if (optionNode) choose(matches[Number(optionNode.dataset.optionIndex)]);
  });
  close();
  return root;
}

document.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-theme-choice]');
  if (!choice) return;
  applyTheme(choice.dataset.themeChoice);
  for (const button of choice.parentElement.children) {
    button.setAttribute('aria-pressed', String(button === choice));
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-copy], [data-copy-link]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy ?? location.href);
  } catch {
    return;
  }
  const original = button.innerHTML;
  button.innerHTML = String(icon('check'));
  setTimeout(() => {
    button.innerHTML = original;
  }, COPIED_MS);
});
