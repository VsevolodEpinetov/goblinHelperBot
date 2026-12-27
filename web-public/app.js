/* Мини-апка логова. Без сборки: один файл, ES2020, никаких зависимостей.
   Сборщик сюда не затащен намеренно — на сервере мало памяти, а экранов пока
   немного. Когда их станет больше, это первое, что поедет на Vite. */

(function () {
  'use strict';

  var tg = window.Telegram && window.Telegram.WebApp;
  var state = { token: null, me: null, shelf: null, tab: 'shelf', raids: [], raidId: null };

  var route = window.LAIR_ROUTE;

  var screen = document.getElementById('screen');

  // Пути целыми строками: сервер переписывает их на имена с хешем содержимого.
  var RANK_ART = {
    wood: 'art/rank-wood.webp',
    bronze: 'art/rank-bronze.webp',
    silver: 'art/rank-silver.webp',
    gold: 'art/rank-gold.webp',
    platinum: 'art/rank-platinum.webp',
    diamond: 'art/rank-diamond.webp',
    mithril: 'art/rank-mithril.webp',
    legend: 'art/rank-legend.webp',
  };
  var FRAME_ART = {
    wood: 'art/frame-wood.webp',
    bronze: 'art/frame-bronze.webp',
    silver: 'art/frame-silver.webp',
    gold: 'art/frame-gold.webp',
    platinum: 'art/frame-platinum.webp',
    diamond: 'art/frame-diamond.webp',
    mithril: 'art/frame-mithril.webp',
    legend: 'art/frame-legend.webp',
  };
  var SEAL_ART = {
    sbp_payment: 'art/seal-sbp_payment.webp',
    years_of_service: 'art/seal-years_of_service.webp',
    raid_leader: 'art/seal-raid_leader.webp',
    raid_regular: 'art/seal-raid_regular.webp',
    chat_voice: 'art/seal-chat_voice.webp',
    ks_hunter: 'art/seal-ks_hunter.webp',
    collector: 'art/seal-collector.webp',
    veteran: 'art/seal-veteran.webp',
  };
  var ITEM_ART = {
    common: 'art/item-scroll-common.webp',
    rare: 'art/item-scroll-rare.webp',
  };

  function art(src, className) {
    return src ? el('img', { class: className, src: src, alt: '', draggable: 'false' }) : null;
  }
  var rankSlot = document.getElementById('rank');

  // ---------- мелкие помощники -----------------------------------------

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === 'class') node.className = attrs[key];
        else if (key === 'text') node.textContent = attrs[key];
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), attrs[key]);
        // false и пустые значения пропускаем: setAttribute('disabled', false) кнопку выключил бы.
        else if (attrs[key] !== false && attrs[key] != null) {
          node.setAttribute(key, tag === 'img' && key === 'src' ? route.mediaUrl(attrs[key]) : attrs[key]);
        }
      });
    }
    (children || []).forEach(function (child) {
      if (child) node.appendChild(child);
    });
    return node;
  }

  function stars(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ★';
  }

  function rubles(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽';
  }

  function api(path, options) {
    var init = options || {};
    var headers = {};
    if (state.token) headers.authorization = 'Bearer ' + state.token;
    if (init.method && init.method !== 'GET') return request(path, init, headers).then(unwrap);
    return route.read(path, headers).then(function (reply) {
      return reply || request(path, init, headers);
    }).then(unwrap);
  }

  function request(path, init, headers) {
    headers['content-type'] = 'application/json';
    return fetch(path, {
      method: init.method || 'GET',
      headers: headers,
      body: init.body ? JSON.stringify(init.body) : undefined,
    }).catch(function () {
      throw new Error('network');
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        return { ok: response.ok, data: data };
      });
    });
  }

  function unwrap(reply) {
    if (!reply.ok) throw new Error((reply.data && reply.data.error) || 'internal');
    if (reply.data === null) throw new Error('internal');
    return reply.data;
  }

  // Коды ошибок сервера — в слова. Код наружу не показываем: человеку он ничего не скажет.
  var ERRORS = {
    network: 'Нет связи с логовом. Проверь интернет и попробуй ещё раз.',
    no_session: 'Сессия истекла. Закрой мини-приложение и открой заново.',
    init_data_replayed: 'Эта попытка входа уже использована. Закрой логово и открой заново.',
    locked: 'Логово открыто только своим.',
    already_owned: 'Это у тебя уже есть.',
    invoice_failed: 'Telegram не создал окно оплаты. Звёзды не списаны, попробуй через минуту.',
    no_month: 'Этого месяца уже нет на полке.',
    no_collection: 'Эта коллекция пропала или скрыта.',
    no_kickstarter: 'Этого кикстартера больше нет.',
    not_owned: 'Этот кикстартер не твой: сначала его надо получить.',
    tier_unavailable: 'Этот уровень для этого месяца не продаётся.',
    not_approved: 'Совет ещё не допустил тебя.',
    month_not_owned: 'Этот месяц ещё не твой: сначала возьми архив.',
    group_unpaid: 'В общую группу пускают после первого оплаченного архива.',
    no_access: 'Доступа в эту коллекцию за тобой нет.',
    not_for_sale: 'Эта коллекция сейчас не продаётся.',
    sold_out: 'Места в этой коллекции кончились.',
    failed: 'Телеграм не ответил. Попробуй ещё раз через минуту.',
    raid_closed: 'Сбор уже закрыт.',
    no_raid: 'Этого рейда больше нет.',
    no_scrolls: 'Свитков в инвентаре не осталось.',
    too_many: 'Слишком часто. Подожди немного и повтори.',
    view_only: 'Это просмотр чужими глазами: действия выключены.',
    no_goblin: 'Такого гоблина в логове нет.',
  };
  var ERROR_FALLBACK = 'В логове что-то сломалось. Попробуй позже.';

  function errorText(err) {
    var code = err && err.message;
    return (code && ERRORS[code]) || ERROR_FALLBACK;
  }

  function alertError(err) {
    if (tg) tg.showAlert(errorText(err));
  }

  // ---------- кнопки телеграма ------------------------------------------
  // Назад и главное действие — нативные: «назад» в шапке телеграма ведёт на экран выше,
  // а не закрывает логово, и кнопка оплаты не уезжает со скроллом.

  function supports(version) {
    return Boolean(tg && tg.isVersionAtLeast && tg.isVersionAtLeast(version));
  }

  var backHandler = null;
  // false — нативной кнопки нет, экран рисует свою.
  function setBack(handler) {
    if (!supports('6.1') || !tg.BackButton) return false;
    if (backHandler) tg.BackButton.offClick(backHandler);
    backHandler = handler || null;
    if (backHandler) {
      tg.BackButton.onClick(backHandler);
      tg.BackButton.show();
    } else {
      tg.BackButton.hide();
    }
    return true;
  }

  var mainHandler = null;
  function setMain(options) {
    if (!tg || !tg.MainButton) return false;
    var main = tg.MainButton;
    if (mainHandler) main.offClick(mainHandler);
    mainHandler = null;
    main.hideProgress();
    if (!options) {
      main.hide();
      return true;
    }
    mainHandler = options.onClick;
    main.setParams({ text: options.text, color: '#9ef01a', text_color: '#0a1003', is_active: true, is_visible: true });
    main.onClick(mainHandler);
    return true;
  }

  function haptic(kind) {
    if (!supports('6.1') || !tg.HapticFeedback) return;
    if (kind === 'select') tg.HapticFeedback.selectionChanged();
    else tg.HapticFeedback.notificationOccurred(kind);
  }

  // Своя кнопка «назад» — только где телеграм не даёт нативной.
  function backFallback(label, handler) {
    return setBack(handler) ? null : el('button', { class: 'btn btn--ghost btn--sm cut-s', text: label, onclick: handler });
  }

  function goShelf() {
    state.tab = 'shelf';
    window.scrollTo(0, 0);
    draw();
  }

  // Картинка, которая не загрузилась, становится заглушкой, а не пустой рамкой.
  function picture(src, className) {
    if (!src) return el('div', { class: className + ' picture--empty' });
    var image = el('img', { class: className, src: src, alt: '', loading: 'lazy', draggable: 'false' });
    image.addEventListener('error', function () {
      image.replaceWith(el('div', { class: className + ' picture--empty' }));
    });
    return image;
  }

  // Стрелка «уходит наружу»: кнопка ведёт в канал телеграма.
  function outIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'out-icon');
    ['M7 7h10v10', 'M7 17 17 7'].forEach(function (d) {
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function openButton(url) {
    return el('button', {
      class: 'btn btn--ghost btn--sm release__open',
      onclick: function () { openLink(url); },
    }, [el('span', { text: 'Открыть' }), outIcon()]);
  }

  function show(node) {
    setMain(null);
    setBack(null);
    screen.innerHTML = '';
    screen.appendChild(node);
    // Перезапуск появления: класс снимается, браузер пересчитывает раскладку, класс возвращается.
    screen.classList.remove('screen--enter');
    void screen.offsetWidth;
    screen.classList.add('screen--enter');
  }

  function message(title, text, action) {
    return el('div', { class: 'center' }, [
      el('div', {}, [
        el('div', { class: 'month__name', text: title }),
        el('p', { text: text }),
        action || null,
      ]),
    ]);
  }

  // ---------- экраны -----------------------------------------------------

  function monthCard(month) {
    var tiers = month.tiers || [];
    var best = tiers[0] || {};
    var priceNode = null;

    if (month.locked) {
      priceNode = el('span', { class: 'stencil stencil--lock', text: 'заперто' });
    } else if (tiers.some(function (t) { return t.owned; })) {
      priceNode = el('span', { class: 'stencil stencil--own', text: 'твой' });
    } else if (best.price != null) {
      priceNode = el('div', { class: 'price' }, [
        best.wasPrice ? el('s', { text: stars(best.wasPrice).replace(' ★', '') }) : null,
        document.createTextNode(stars(best.price)),
      ]);
    }

    var cover = el('div', { class: 'month__cover' }, coverArt(month.covers).concat([
      el('div', { class: 'month__plate' }, [
        el('div', { class: 'month__name', text: month.title }),
        el('div', {
          class: 'month__meta',
          text: month.isCurrent ? 'текущий месяц · доступ навсегда' : whenLabel(month),
        }),
      ]),
    ]));

    return el('div', { class: 'month cut', onclick: function () { openMonth(month); } }, [
      el('div', { class: 'month__in' }, [
        cover,
        el('div', { class: 'month__foot' }, [
          month.locked
            ? el('span', { class: 'row__sub', text: 'только для своих' })
            : el('span', { class: 'row__sub', text: tiers.map(tierLabel).join(' · ') }),
          el('div', { style: 'margin-left:auto' }, [priceNode]),
        ]),
      ]),
    ]);
  }

  // Коллаж из обложек студий месяца; пока релизов нет — прежние силуэты.
  function coverArt(covers) {
    var list = (covers || []).slice(0, 4);
    if (list.length === 0) return [el('i'), el('i'), el('i'), el('i'), el('i'), el('i')];
    return [el('div', { class: 'collage collage--' + list.length }, list.map(function (src) {
      return el('img', { src: src, alt: '', loading: 'lazy', draggable: 'false' });
    }))];
  }

  function tierLabel(tier) {
    return tier.tier === 'plus' ? 'расширенный' : 'обычный';
  }

  function whenLabel(month) {
    return state.shelf && month.period > state.shelf.current ? 'можно взять заранее' : 'прошлый месяц';
  }

  function monthRow(month) {
    var owned = (month.tiers || []).some(function (t) { return t.owned; });
    var right = month.locked
      ? el('span', { class: 'stencil stencil--lock', text: 'заперто' })
      : owned
        ? el('span', { class: 'stencil stencil--own', text: 'твой' })
        : el('div', { class: 'price price--sm', text: stars(firstPrice(month)) });

    return el('div', {
      class: 'row cut-s' + (month.locked ? ' row--locked' : ''),
      onclick: function () { if (!month.locked) openMonth(month); },
    }, [
      el('div', { class: 'row__thumb' }, [
        month.covers && month.covers[0] && !month.locked
          ? el('img', { src: month.covers[0], alt: '', loading: 'lazy', draggable: 'false' })
          : el('u'),
      ]),
      el('div', {}, [
        el('div', { class: 'row__name', text: month.title }),
        el('div', {
          class: 'row__sub',
          text: month.locked ? 'только для своих' : (month.tiers || []).map(tierLabel).join(' · '),
        }),
      ]),
      el('div', { class: 'row__right' }, [right]),
    ]);
  }

  function firstPrice(month) {
    var withPrice = (month.tiers || []).filter(function (t) { return t.price != null; });
    return withPrice.length ? withPrice[0].price : 0;
  }


  function openMonth(month) {
    if (month.locked) return;
    state.tab = 'month';
    window.scrollTo(0, 0);
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' })])]));
    setBack(goShelf);
    hideNav();
    api('/api/month?period=' + encodeURIComponent(month.period))
      .then(function (reply) { renderMonth(reply, null); })
      .catch(function (err) {
        show(message('Не открылось', errorText(err), backFallback('« Назад в архивы', goShelf)));
        setBack(goShelf);
      });
  }

  function hideNav() {
    var due = document.querySelector('.duebar');
    if (due) due.remove();
    var nav = document.querySelector('.navbar');
    if (nav) nav.remove();
    document.body.classList.remove('has-nav');
  }

  function tierName(tier) {
    return tier.tier === 'plus' ? 'Расширенный' : 'Обычный';
  }

  // chosenTier — что выбрал человек; при первом показе — первый не купленный уровень.
  function renderMonth(month, chosenTier) {
    var open = month.tiers.filter(function (t) { return !t.owned; });
    var chosen = open.filter(function (t) { return t.tier === chosenTier; })[0] || open[0] || null;

    function tierCard(tier) {
      // Купленный уровень — статус, а не вариант выбора: без кружка и без нажатия.
      if (tier.owned) {
        return el('div', { class: 'pick pick--owned cut-s' }, [
          el('div', { class: 'pick__in' }, [
            el('div', { class: 'pick__top' }, [
              el('div', { class: 'pick__name', text: tierName(tier) }),
              el('span', { class: 'stencil stencil--own', text: 'твой' }),
            ]),
          ].concat(tier.gives.map(function (line) {
            return el('div', { class: 'pick__prop' }, [el('u', { text: '+' }), el('span', { text: line })]);
          })).concat([
            el('button', {
              class: 'btn btn--ghost btn--sm cut-s pick__door', type: 'button', text: 'Войти в канал',
              onclick: function (event) { takeKey(event.currentTarget, '/api/month/enter', { period: month.period, tier: tier.tier }); },
            }),
          ])),
        ]);
      }
      var on = chosen && tier.tier === chosen.tier;
      return el('button', {
        type: 'button',
        class: 'pick cut-s' + (on ? ' pick--on' : ''),
        'aria-pressed': on ? 'true' : 'false',
        onclick: function () {
          if (on) return;
          haptic('select');
          renderMonth(month, tier.tier);
        },
      }, [
        el('div', { class: 'pick__in' }, [
          el('div', { class: 'pick__top' }, [
            el('div', { class: 'pick__name', text: tierName(tier) }),
            el('div', { class: 'price price--sm' }, [
              tier.upgrade ? el('span', { class: 'price__note', text: 'доплата' }) : null,
              tier.wasPrice ? el('s', { text: grouped(tier.wasPrice) }) : null,
              document.createTextNode(stars(tier.price)),
            ]),
            el('div', { class: 'pick__dot' }),
          ]),
        ].concat(tier.gives.map(function (line) {
          return el('div', { class: 'pick__prop' }, [el('u', { text: '+' }), el('span', { text: line })]);
        })).concat([
          el('div', { class: 'pick__prop' }, [el('u', { text: '+' }), el('span', { text: grouped(tier.xp) + ' опыта' })]),
        ])),
      ]);
    }

    var nodes = [
      el('div', { class: 'month cut' }, [
        el('div', { class: 'month__in' }, [
          el('div', { class: 'month__cover', style: 'height:132px' }, coverArt(releaseCovers(month)).concat([
            el('div', { class: 'month__plate' }, [
              el('div', { class: 'month__name', text: month.title }),
              el('div', { class: 'month__meta', text: month.isCurrent ? 'текущий месяц' : whenLabel(month) }),
            ]),
          ])),
        ]),
      ]),
    ];

    month.tiers.forEach(function (tier) { nodes.push(tierCard(tier)); });

    if (!chosen) {
      nodes.push(el('div', { class: 'hint', text: 'Оба архива месяца уже у тебя. Брать нечего.' }));
    } else {
      var buyText = (chosen.upgrade ? 'Доплатить ' : 'Купить ') + stars(chosen.price);
      var buy = function (control) {
        buyWithStars(control, '/api/buy/month', { period: month.period, tier: chosen.tier });
      };
      var native = setMain({ text: buyText, onClick: function () { buy(mainControl(buyText)); } });
      if (!native) {
        nodes.push(el('button', {
          class: 'btn cut-s',
          text: buyText,
          onclick: function (event) { buy(buttonControl(event.currentTarget)); },
        }));
      }
      if (chosen.sbpUrl) {
        nodes.push(el('button', {
          class: 'btn btn--ghost btn--sm cut-s',
          text: 'Перевод по СБП' + (chosen.priceRub ? ' · ' + rubles(chosen.priceRub) : ''),
          onclick: function () { openLink(chosen.sbpUrl); },
        }));
        nodes.push(el('div', { class: 'hint', text: 'По кнопке откроется бот, он примет скрин перевода. Совет проверит перевод руками, и доступ откроется.' }));
      } else if (!month.sbpAvailable) {
        nodes.push(el('div', { class: 'hint', text: 'Перевод по СБП открывает трофей «Знаток людских банков».' }));
      }
    }

    var inside = releasesPanel(month.releases || []);
    if (inside) nodes.push(inside);

    var back = backFallback('« Назад в архивы', goShelf);
    if (back) nodes.push(back);

    // show() сбрасывает кнопки телеграма: свои ставим заново после него.
    var keepScroll = window.scrollY;
    show(el('div', { class: 'stack' }, nodes));
    if (chosenTier) window.scrollTo(0, keepScroll);
    setBack(goShelf);
    if (chosen) setMain({ text: buyText, onClick: function () { buy(mainControl(buyText)); } });
    hideNav();
  }

  // Ключ личный: сервер выписывает ссылку, телеграм открывает её, заявку одобряет бот.
  function takeKey(button, path, payload) {
    var label = button.textContent;
    button.disabled = true;
    button.textContent = 'Несу ключ…';
    api(path, { method: 'POST', body: payload })
      .then(function (reply) { openLink(reply.url); })
      .catch(alertError)
      .then(function () { button.disabled = false; button.textContent = label; });
  }

  // То, для чего нужен чат, живёт в боте: ссылка сразу запускает нужное.
  function botButton(text, start) {
    if (!state.me.botUrl) return null;
    return el('button', {
      class: 'btn btn--ghost btn--sm cut-s', type: 'button', text: text,
      onclick: function () { openLink(state.me.botUrl + '?start=' + start); },
    });
  }

  function doorsPanel() {
    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [el('b', { text: 'Двери логова' })]),
        el('div', { class: 'stack' }, [
          el('button', {
            class: 'btn btn--ghost btn--sm cut-s', type: 'button', text: 'Войти в общую группу',
            onclick: function (event) { takeKey(event.currentTarget, '/api/group/enter', {}); },
          }),
          botButton('Собрать свой рейд', 'raid_new'),
          botButton('Взять гостинец', 'gift'),
        ].filter(Boolean)),
      ]),
    ]);
  }

  // 1 студия, 2 студии, 5 студий.
  function count(n, forms) {
    var mod10 = n % 10, mod100 = n % 100;
    var form = mod10 === 1 && mod100 !== 11 ? forms[0]
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? forms[1] : forms[2];
    return grouped(n) + ' ' + form;
  }
  var STUDIOS = ['студия', 'студии', 'студий'];
  var MODELS = ['модель', 'модели', 'моделей'];

  // Студии без посчитанных моделей (у Loot в сборке один архив) счёт не портят.
  function tally(studios, models) {
    return count(studios, STUDIOS) + (models > 0 ? ' · ' + count(models, MODELS) : '');
  }

  function releaseCovers(month) {
    return (month.releases || []).map(function (release) { return release.cover; }).filter(Boolean);
  }

  var PREVIEWS_SHOWN = 8;
  // С этого числа студий список уже не окинуть взглядом: появляется поиск.
  var SEARCH_FROM = 12;

  function plainName(text) {
    return text.toLowerCase().replace(/[^a-z0-9а-яё]/g, '');
  }

  // Знаки, пробелы и «The» в начале не мешают: «the dtl» находит то же, что «DTL». Правило общее с админкой (format.js, searchHit).
  function searchHit(texts, query) {
    var needle = query.trim().toLowerCase().replace(/^the\s+/, '');
    var squeezed = plainName(needle);
    return !needle || texts.some(function (text) {
      return text && (text.toLowerCase().indexOf(needle) !== -1 || (squeezed.length >= 5 && plainName(text).indexOf(squeezed) !== -1));
    });
  }

  // Поиск по студии и паку: в месяце бывает под две сотни релизов.
  function releaseSearch(cards) {
    var empty = el('div', { class: 'hint', text: 'Такой студии в этом месяце нет.', hidden: '' });
    var input = el('input', {
      class: 'seek', type: 'search', placeholder: 'Найти студию', 'aria-label': 'Найти студию',
      autocomplete: 'off', enterkeyhint: 'search',
      oninput: function () {
        var query = input.value.trim().toLowerCase();
        var shown = 0;
        cards.forEach(function (card) {
          var match = searchHit(card.names, query);
          card.node.hidden = !match;
          if (match) shown += 1;
        });
        empty.hidden = shown > 0;
      },
    });
    return [input, empty];
  }

  // Что лежит в месяце: студия, её обложка и превью моделей. Видно и до покупки —
  // это и есть витрина, ради которой месяц берут.
  function releasesPanel(releases) {
    if (releases.length === 0) return null;
    var models = releases.reduce(function (sum, release) { return sum + release.models; }, 0);
    var cards = releases.map(function (release) {
      return { names: [release.studio, release.pack].concat(release.also || []), node: releaseCard(release) };
    });
    return el('div', { class: 'stack' }, [
      el('div', { class: 'tape' }),
      el('div', { class: 'panel__head', style: 'padding:0 2px' }, [
        el('b', { text: 'Что внутри' }),
        el('span', { text: tally(releases.length, models) }),
      ]),
    ].concat(releases.length >= SEARCH_FROM ? releaseSearch(cards) : [])
      .concat(cards.map(function (card) { return card.node; })));
  }

  function releaseCard(release) {
    var extra = release.previews.length - PREVIEWS_SHOWN;
    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'release__head' }, [
          picture(release.cover, 'release__cover'),
          el('div', { class: 'release__title' }, [
            el('div', { class: 'row__name', text: release.studio }),
            el('div', { class: 'row__sub', text: [release.pack, release.models > 0 ? count(release.models, MODELS) : null].filter(Boolean).join(' · ') }),
            release.tier === 'plus' ? el('div', { class: 'release__tier', text: 'только в расширенном' }) : null,
          ]),
          release.url ? openButton(release.url) : null,
        ]),
        release.previews.length
          ? el('div', { class: 'previews' }, release.previews.slice(0, PREVIEWS_SHOWN).map(function (preview, index) {
              var tile = el('div', { class: 'preview', title: preview.name }, [
                el('img', { src: preview.image, alt: preview.name, loading: 'lazy', draggable: 'false' }),
              ]);
              if (index === PREVIEWS_SHOWN - 1 && extra > 0) tile.appendChild(el('span', { class: 'preview__more', text: '+' + extra }));
              return tile;
            }))
          : null,
      ]),
    ]);
  }

  // ---------- коллекции ---------------------------------------------------

  var RELEASES = ['релиз', 'релиза', 'релизов'];

  function openLink(url) {
    if (tg) tg.openTelegramLink(url);
    else window.open(url, '_blank');
  }

  // Сайт вне телеграма: openTelegramLink принимает только t.me и на чужом адресе падает.
  function openOutside(url) {
    if (tg && tg.openLink) tg.openLink(url);
    else window.open(url, '_blank');
  }

  // Поле поиска над списком карточек: card = { names, node }.
  function listSearch(cards, options) {
    var empty = el('div', { class: 'hint', text: options.empty, hidden: '' });
    var input = el('input', {
      class: 'seek', type: 'search', placeholder: options.placeholder, 'aria-label': options.placeholder,
      autocomplete: 'off', enterkeyhint: 'search',
      oninput: function () {
        var query = input.value.trim().toLowerCase();
        var shown = 0;
        cards.forEach(function (card) {
          var match = searchHit(card.names, query);
          card.node.hidden = !match;
          if (match) shown += 1;
        });
        if (options.onFilter) options.onFilter(query);
        empty.hidden = shown > 0;
      },
    });
    return [input, empty];
  }

  // Каталог коллекций: все релизы одной студии в одном канале.
  function renderCollections() {
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' })])]));
    api('/api/collections')
      .then(function (reply) {
        if (state.tab !== 'collections') return;
        var cards = reply.items.map(function (collection) {
          var node = el('button', { class: 'row collection', type: 'button', onclick: function () { openCollection(collection.id); } }, [
            el('div', { class: 'row__thumb' }, [collection.cover ? picture(collection.cover, 'row__img') : el('u')]),
            el('div', { class: 'collection__title' }, [
              el('div', { class: 'row__name', text: collection.studio }),
              el('div', { class: 'row__sub', text: [count(collection.releases, RELEASES), collection.years, collection.price ? stars(collection.price) : null, collection.priceRub ? rubles(collection.priceRub) : null].filter(Boolean).join(' · ') }),
            ]),
          ]);
          return { names: [collection.studio].concat(collection.also || []), node: node };
        });
        show(el('div', { class: 'stack' }, [
          el('div', { class: 'panel__head', style: 'padding:0 2px' }, [
            el('b', { text: 'Коллекции' }),
            el('span', { text: count(cards.length, ['студия', 'студии', 'студий']) }),
          ]),
          el('div', { class: 'hint', text: cards.length
            ? 'Все релизы одной студии в одном канале. Что внутри, видно всем. Где указана цена, доступ можно купить; в остальные впускает совет логова.'
            : 'Коллекций пока нет: совет ещё собирает первые.' }),
        ].concat(cards.length >= SEARCH_FROM ? listSearch(cards, { placeholder: 'Найти студию', empty: 'Такой коллекции нет.' }) : [])
          .concat(cards.length ? [el('div', { class: 'list' }, cards.map(function (card) { return card.node; }))] : [])));
      })
      .catch(function (err) {
        show(message('Не открылось', errorText(err)));
      });
  }

  function openCollection(id) {
    state.tab = 'collection';
    window.scrollTo(0, 0);
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' })])]));
    setBack(goCollections);
    api('/api/collection?id=' + encodeURIComponent(id))
      .then(renderCollection)
      .catch(function (err) {
        show(message('Не открылось', errorText(err), backFallback('« Назад к коллекциям', goCollections)));
        setBack(goCollections);
      });
    renderNav();
  }

  function goCollections() {
    state.tab = 'collections';
    window.scrollTo(0, 0);
    draw();
  }

  function collectionEntry(entry) {
    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'release__head' }, [
          picture(entry.cover, 'release__cover'),
          el('div', { class: 'release__title' }, [
            el('div', { class: 'row__name', text: entry.pack || entry.month || 'Релиз' }),
            entry.pack && entry.month ? el('div', { class: 'row__sub', text: entry.month }) : null,
          ]),
          entry.url ? openButton(entry.url) : null,
        ]),
      ]),
    ]);
  }

  function doorError(err) {
    alertError(err);
  }

  // Просьба впустить в закрытую коллекцию: бот отнесёт её в чат совета.
  function askAccess(button, collection, note) {
    button.disabled = true;
    api('/api/collection/ask', { method: 'POST', body: { id: collection.id } })
      .then(function (reply) {
        haptic('success');
        note.textContent = reply.status === 'already' ? 'Ты уже просил: просьба у совета.' : 'Просьба ушла совету.';
        note.classList.add('hint--done');
        button.remove();
      })
      .catch(function (err) {
        button.disabled = false;
        haptic('error');
        alertError(err);
      });
  }

  // Ключ — одноразовая ссылка-заявка: бот одобрит её только тому, кому выписал.
  function enterCollection(button, collection) {
    var label = button.textContent;
    button.textContent = 'Несу ключ…';
    button.disabled = true;
    api('/api/collection/enter', { method: 'POST', body: { id: collection.id } })
      .then(function (reply) { openLink(reply.url); })
      .catch(doorError)
      .then(function () {
        button.textContent = label;
        button.disabled = false;
      });
  }

  function buyCollection(button, collection) {
    if (!tg || !tg.openInvoice) {
      if (tg) tg.showAlert('Оплата звёздами доступна только из телеграма.');
      return;
    }
    var label = button.textContent;
    button.textContent = 'Открываю оплату…';
    button.disabled = true;
    api('/api/buy/collection', { method: 'POST', body: { id: collection.id } })
      .then(function (reply) {
        tg.openInvoice(reply.url, function (status) {
          if (status === 'failed') tg.showAlert('Оплата не прошла. Попробуй ещё раз.');
          // Доступ записывает бот: после оплаты перечитываем экран, а не верим окну оплаты.
          if (status === 'paid') return openCollection(collection.id);
          button.textContent = label;
          button.disabled = false;
        });
      })
      .catch(function (err) {
        button.textContent = label;
        button.disabled = false;
        doorError(err);
      });
  }

  function collectionDoor(collection) {
    if (collection.access === 'member') {
      return el('button', { class: 'btn cut-s', text: 'Открыть канал коллекции', onclick: function () { openLink(collection.channelUrl); } });
    }
    if (collection.access === 'granted') {
      return el('div', { class: 'stack' }, [
        el('div', { class: 'hint', text: 'Доступ в эту коллекцию у тебя есть. Ключ пустит только тебя: нажми, и бот одобрит заявку в канал.' }),
        el('button', { class: 'btn cut-s', text: 'Войти в канал', onclick: function (event) { enterCollection(event.currentTarget, collection); } }),
      ]);
    }
    if (collection.access === 'buy') {
      return el('div', { class: 'stack' }, [
        el('div', { class: 'hint', text: 'Доступ в канал коллекции навсегда: все релизы студии, что уже лежат, и те, что добавятся.'
          + (collection.seatsLeft !== null ? ' Осталось мест: ' + collection.seatsLeft + '.' : '') }),
        collection.price
          ? el('button', { class: 'btn cut-s', text: 'Купить доступ за ' + stars(collection.price), onclick: function (event) { buyCollection(event.currentTarget, collection); } })
          : null,
        // Скрин перевода принимает бот: в мини-апке чата нет.
        collection.sbpUrl
          ? el('button', {
              class: collection.price ? 'btn btn--ghost btn--sm cut-s' : 'btn cut-s',
              text: 'Перевод по СБП · ' + rubles(collection.priceRub),
              onclick: function () { openLink(collection.sbpUrl); },
            })
          : null,
        collection.sbpUrl
          ? el('div', { class: 'hint', text: 'По кнопке перевода откроется бот: он назовёт реквизиты и примет скрин. Совет зачтёт перевод руками, ключ придёт в личку.' })
          : null,
      ]);
    }
    if (collection.access === 'soldOut') {
      return el('div', { class: 'stack' }, [
        el('span', { class: 'stencil stencil--lock', text: 'мест нет' }),
        el('div', { class: 'hint', text: 'Все места в этой коллекции заняты. Что внутри, видно ниже.' }),
      ]);
    }
    var note = el('div', { class: 'hint', text: 'Эту коллекцию не продают: впускает совет. Можно попросить — просьба уйдёт совету. Что внутри, видно ниже.' });
    return el('div', { class: 'stack' }, [
      el('span', { class: 'stencil stencil--lock', text: 'закрытая' }),
      note,
      el('button', {
        class: 'btn btn--ghost btn--sm cut-s',
        text: 'Попросить допуск',
        onclick: function (event) { askAccess(event.currentTarget, collection, note); },
      }),
    ]);
  }

  function renderCollection(collection) {
    if (state.tab !== 'collection') return;
    var groups = [];
    collection.entries.forEach(function (entry) {
      var title = entry.year || 'Вне месяцев';
      var last = groups[groups.length - 1];
      if (!last || last.title !== title) {
        last = { title: title, head: el('div', { class: 'collection__year', text: title }), cards: [] };
        groups.push(last);
      }
      last.cards.push({ names: [entry.pack, entry.month], node: collectionEntry(entry) });
    });
    var cards = groups.reduce(function (all, group) { return all.concat(group.cards); }, []);
    var nodes = [
      backFallback('« Назад к коллекциям', goCollections),
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [
            el('b', { text: collection.studio }),
            el('span', { text: count(collection.entries.length, RELEASES) }),
          ]),
          collectionDoor(collection),
        ]),
      ]),
    ];
    if (cards.length >= SEARCH_FROM) {
      nodes = nodes.concat(listSearch(cards, {
        placeholder: 'Найти релиз',
        empty: 'Такого релиза в коллекции нет.',
        // Заголовок года без единой видимой карточки тоже прячем.
        onFilter: function () {
          groups.forEach(function (group) {
            group.head.hidden = group.cards.every(function (card) { return card.node.hidden; });
          });
        },
      }));
    }
    groups.forEach(function (group) {
      nodes.push(group.head);
      group.cards.forEach(function (card) { nodes.push(card.node); });
    });
    show(el('div', { class: 'stack' }, nodes));
    setBack(goCollections);
  }

  // Чем показать «занято» на время оплаты: своей кнопкой или нативной главной.
  function buttonControl(button) {
    var label = button.textContent;
    return {
      busy: function () { button.textContent = 'Открываю оплату…'; button.disabled = true; },
      idle: function () { button.textContent = label; button.disabled = false; },
    };
  }

  function mainControl(label) {
    return {
      busy: function () { tg.MainButton.showProgress(false); tg.MainButton.disable(); },
      idle: function () { tg.MainButton.hideProgress(); tg.MainButton.enable(); tg.MainButton.setText(label); },
    };
  }

  // Покупка: сервер отдаёт ссылку-инвойс, телеграм открывает окно оплаты.
  // Доступ выдаёт бот по successful_payment — поэтому после «paid» перечитываем
  // своё состояние, а не верим клиенту.
  function buyWithStars(control, path, payload) {
    if (!tg || !tg.openInvoice) {
      if (tg) tg.showAlert('Оплата звёздами доступна только из телеграма.');
      return;
    }
    control.busy();
    api(path, { method: 'POST', body: payload })
      .then(function (reply) {
        tg.openInvoice(reply.url, function (status) {
          control.idle();
          if (status === 'paid') {
            haptic('success');
            reload('Оплата прошла. Открываю логово заново…');
          } else if (status === 'failed') {
            haptic('error');
            tg.showAlert('Оплата не прошла. Попробуй ещё раз.');
          }
        });
      })
      .catch(function (err) {
        control.idle();
        haptic('error');
        alertError(err);
      });
  }

  // Доступ мог открыться (первая оплата открывает всё логово) — перезагружаем
  // всё состояние разом, чтобы навбар и доступные экраны пришли верные.
  function reload(note) {
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' }), el('p', { text: note || 'Обновляю…' })])]));
    Promise.all([api('/api/me'), api('/api/shelf')])
      .then(function (results) {
        state.me = results[0];
        state.shelf = results[1];
        state.tab = 'shelf';
        drawRank();
        land();
      })
      .catch(function () { boot(); });
  }

  function freshReleasesPanel(fresh, month) {
    if (!fresh || !fresh.studios || fresh.studios.length === 0) return null;
    var names = fresh.studios.slice(0, 3).join(', ') + (fresh.studios.length > 3 ? ' и ещё ' + (fresh.studios.length - 3) : '');
    return el('div', { class: 'panel cut', onclick: month ? function () { openMonth(month); } : undefined }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [
          el('b', { text: 'Новое за неделю' }),
          el('span', { text: '+' + tally(fresh.studios.length, fresh.models) }),
        ]),
        fresh.covers.length
          ? el('div', { class: 'fresh__covers' }, fresh.covers.map(function (src) { return el('img', { src: src, alt: '', loading: 'lazy' }); }))
          : null,
        el('div', { class: 'row__sub', style: 'margin-top:8px', text: names }),
      ]),
    ]);
  }

  function drawRank() {
    rankSlot.textContent = state.me.approved ? (state.me.rank.title + ' · ' + state.me.rank.level) : 'чужак';
    drawViewBar();
  }

  // ---------- чужими глазами ---------------------------------------------
  // Только владельцу логова: сервер отдаёт список и переключает взгляд, действия при этом режет.

  var VIEW_KINDS = [
    { id: 'all', label: 'Все' },
    { id: 'paid', label: 'Оплатили' },
    { id: 'unpaid', label: 'Не оплатили' },
    { id: 'outsider', label: 'Чужаки' },
  ];
  var VIEW_STATUS = { outsider: 'чужак', unpaid: 'месяц не оплачен', regular: 'обычный', plus: 'расширенный' };
  var VIEW_SEARCH_DELAY_MS = 250;

  // Полоса под шапкой, пока смотришь не своими глазами: чужой экран нельзя принять за свой.
  function drawViewBar() {
    var old = document.querySelector('.viewbar');
    if (old) old.remove();
    var viewing = state.me && state.me.viewAs && state.me.viewAs.active;
    if (!viewing || state.tab === 'view') return;
    var bar = el('div', { class: 'viewbar' }, [
      el('span', { class: 'viewbar__who' }, [
        document.createTextNode('Глазами: '),
        el('b', { text: state.me.name }),
      ]),
      el('button', { type: 'button', text: 'Сменить', onclick: renderViewPicker }),
    ]);
    document.querySelector('.topbar').after(bar);
  }

  function goblinRow(goblin) {
    var sub = [VIEW_STATUS[goblin.status], goblin.status === 'outsider' ? null : goblin.rankTitle + ' · ' + goblin.level,
      goblin.username ? '@' + goblin.username : null].filter(Boolean).join(' · ');
    return el('button', { class: 'row collection', type: 'button', onclick: function () { chooseView(goblin.id); } }, [
      el('div', { class: 'row__thumb' }, [
        goblin.avatar ? picture(goblin.avatar, 'row__img') : el('span', { class: 'row__initials', text: initialsOf(goblin.name) }),
      ]),
      el('div', { class: 'collection__title' }, [
        el('div', { class: 'row__name', text: goblin.name }),
        el('div', { class: 'row__sub', text: sub }),
      ]),
    ]);
  }

  function renderViewPicker() {
    state.tab = 'view';
    hideNav();
    drawViewBar();
    rankSlot.textContent = '…';
    window.scrollTo(0, 0);

    var kind = 'all';
    var timer = null;
    var asked = 0;
    var list = el('div', { class: 'stack' });
    var input = el('input', {
      class: 'seek', type: 'search', placeholder: 'Имя, ник или id', 'aria-label': 'Найти гоблина',
      autocomplete: 'off', enterkeyhint: 'search',
      oninput: function () {
        clearTimeout(timer);
        timer = setTimeout(load, VIEW_SEARCH_DELAY_MS);
      },
    });
    var kinds = el('div', { class: 'segmented segmented--wide', role: 'tablist' }, VIEW_KINDS.map(function (option) {
      return el('button', {
        type: 'button', role: 'tab', 'aria-selected': option.id === kind ? 'true' : 'false', text: option.label,
        onclick: function () {
          if (kind === option.id) return;
          kind = option.id;
          haptic('select');
          [].forEach.call(kinds.children, function (button, index) {
            button.setAttribute('aria-selected', VIEW_KINDS[index].id === kind ? 'true' : 'false');
          });
          load();
        },
      });
    }));

    function load() {
      var mine = ++asked;
      list.replaceChildren(el('div', { class: 'viewlist__wait' }, [el('div', { class: 'spinner' })]));
      api('/api/view-as/goblins?kind=' + kind + '&q=' + encodeURIComponent(input.value.trim()))
        .then(function (reply) {
          // Ответ на прежний запрос приходит и после нового: показываем только последний.
          if (mine !== asked || state.tab !== 'view') return;
          if (reply.items.length === 0) {
            return list.replaceChildren(el('div', { class: 'hint', text: 'Никого не нашлось.' }));
          }
          var nodes = [el('div', { class: 'list' }, reply.items.map(goblinRow))];
          if (reply.total > reply.items.length) {
            nodes.push(el('div', { class: 'hint', text: 'Показаны первые ' + reply.items.length + ' из ' + grouped(reply.total) + '. Уточни поиск.' }));
          }
          list.replaceChildren.apply(list, nodes);
        })
        .catch(function (err) {
          if (mine !== asked || state.tab !== 'view') return;
          list.replaceChildren(el('div', { class: 'hint', text: errorText(err) }));
        });
    }

    show(el('div', { class: 'stack' }, [
      el('div', { class: 'panel__head', style: 'padding:0 2px' }, [el('b', { text: 'Чьими глазами смотреть' })]),
      el('button', { class: 'btn cut-s', type: 'button', text: 'Своими', onclick: function () { chooseView(null); } }),
      el('div', { class: 'tape' }),
      kinds,
      input,
      list,
    ]));
    load();
  }

  function chooseView(goblinId) {
    haptic('select');
    busy('Открываю логово…');
    api('/api/view-as', { method: 'POST', body: { id: goblinId == null ? '' : goblinId } })
      .then(function () { reload('Открываю логово…'); })
      .catch(function (err) {
        show(message('Не открылось', errorText(err), el('button', {
          class: 'btn btn--ghost btn--sm cut-s', style: 'margin-top:18px', type: 'button', text: 'К списку', onclick: renderViewPicker,
        })));
      });
  }

  // ---------- месяц не оплачен --------------------------------------------
  // На архивах — панель, на остальных вкладках — строка под шапкой. Закрыть нельзя, уходит с оплатой.

  var DUE_SOON_DAYS = 5;

  function dueMonth() {
    if (!state.me || !state.me.due || !state.shelf) return null;
    return (state.shelf.months || []).filter(function (month) { return month.isCurrent; })[0] || null;
  }

  function dueTitle(month) {
    var name = month.title.split(' ')[0];
    return state.me.due.first ? 'Начни с архива за ' + name.toLowerCase() : name + ' ещё не оплачен';
  }

  function dueSoon() {
    return !state.me.due.first && state.me.due.daysLeft <= DUE_SOON_DAYS;
  }

  function duePanel() {
    var month = dueMonth();
    if (!month) return null;
    var days = state.me.due.daysLeft;
    var text = state.me.due.first
      ? 'Оплатишь месяц, и его канал останется у тебя навсегда.'
      : days === 1 ? 'Сегодня последний день месяца.' : 'До конца месяца ' + count(days, ['день', 'дня', 'дней']) + '.';
    return el('section', { class: 'due cut' + (dueSoon() ? ' due--soon' : '') }, [
      el('div', { class: 'due__in' }, [
        el('div', { class: 'due__title', text: dueTitle(month) }),
        el('p', { class: 'due__text', text: text }),
        el('button', { class: 'btn cut-s', type: 'button', text: 'Оплатить', onclick: function () { openMonth(month); } }),
      ]),
    ]);
  }

  function drawDueBar() {
    var old = document.querySelector('.duebar');
    if (old) old.remove();
    var month = dueMonth();
    if (!month || state.tab === 'shelf' || state.tab === 'month' || state.tab === 'view') return;
    var bar = el('div', { class: 'duebar' + (dueSoon() ? ' duebar--soon' : '') }, [
      el('span', { text: dueTitle(month) }),
      el('button', { type: 'button', text: 'Оплатить', onclick: function () { openMonth(month); } }),
    ]);
    (document.querySelector('.viewbar') || document.querySelector('.topbar')).after(bar);
  }

  function renderShelf() {
    var shelf = state.shelf;
    var months = shelf.months || [];
    if (months.length === 0) {
      return show(message('Пусто', 'В архивах пока ни одного месяца. Старейшина ещё не завёл коробки.'));
    }

    var current = months.filter(function (m) { return m.isCurrent; });
    var past = months.filter(function (m) { return !m.isCurrent; });

    var nodes = [duePanel()].filter(Boolean);
    current.forEach(function (month) { nodes.push(monthCard(month)); });
    // Место под рейд держим сразу, чтобы список месяцев не прыгал, когда он подгрузится.
    var raidSlot = el('div', {});
    var freshPanel = freshReleasesPanel(shelf.fresh, current[0]);
    if (freshPanel) nodes.push(freshPanel);
    if (shelf.unlocked) nodes.push(raidSlot);
    if (past.length) {
      nodes.push(el('div', { class: 'tape' }));
      nodes.push(el('div', { class: 'stack' }, past.map(monthRow)));
    }
    if (!shelf.unlocked) {
      nodes.push(el('div', {
        class: 'hint',
        text: 'Прошлые месяцы, кикстартеры и рейды открыты только своим.',
      }));
    }
    show(el('div', { class: 'stack' }, nodes));

    if (shelf.unlocked) {
      api('/api/raids').then(function (data) {
        state.raids = data.raids || [];
        var panel = raidsPanel(state.raids);
        if (panel && raidSlot.isConnected) raidSlot.replaceWith(panel);
        else raidSlot.remove();
      }).catch(function () { raidSlot.remove(); });
    }
  }

  function renderSheet() {
    // Лестница нужна и верхней полосе (длина уровня зависит от ступени), поэтому сперва она.
    if (!state.ranks) {
      busy('Листаю летопись…');
      loadRanks().then(function () { if (state.tab === 'sheet') renderSheet(); })
        .catch(function () { state.ranks = { tiers: [], sources: [] }; renderSheet(); });
      return;
    }
    var me = state.me;
    var rank = me.rank || {};
    var ranks = state.ranks;
    var tier = ranks.tiers.filter(function (t) { return t.name === rank.tier; })[0];
    var levelSpan = tier ? (tier.xpMax == null ? tier.levelStep : (tier.xpMax + 1 - tier.xpMin) / tier.levels) : 0;
    var intoLevel = Math.max(0, levelSpan - (rank.xpToNext || 0));
    var filled = levelSpan > 0 ? Math.round((intoLevel / levelSpan) * 100) : 0;

    var bar = el('div', { class: 'xp xp--level' }, [
      el('i', { style: 'width:' + Math.max(2, Math.min(100, filled)) + '%' }),
      el('b', { text: grouped(Math.round(intoLevel)) + ' / ' + grouped(Math.round(levelSpan)) }),
    ]);

    var look = me.look || { frame: rank.tier, badges: [], frames: [rank.tier], earned: [], badgeTitles: {}, slots: 3 };
    var trophyList = me.trophies || [];
    var trophies = trophyList.filter(function (t) { return t.earned; }).length;
    var ladder = ranks.tiers.length ? [ladderPanel(ranks, rank), sourcesPanel(ranks)] : [];

    show(el('div', { class: 'stack' }, [
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in hero' }, [
          framedAvatar({ avatar: look.avatar, name: me.name, frame: look.frame, size: 'l' }),
          el('div', { class: 'hero__body' }, [
            el('div', { class: 'hero__name' }, [seals(look.badges), el('b', { text: me.name })]),
            el('div', { class: 'panel__head' }, [
              el('span', { class: 'hero__rank', text: rank.title || 'Без ранга' }),
              el('span', { text: 'уровень ' + (rank.level || 1) }),
            ]),
            bar,
            el('div', {
              class: 'row__sub',
              style: 'margin-top:8px',
              text: 'всего ' + grouped(rank.xp || 0) + ' · ' + nextStepWords(rank, tier, ranks) + ' ещё ' + grouped(rank.xpToNext || 0),
            }),
          ]),
        ]),
      ]),
    ].concat([doorsPanel(), boardSlot()]).concat(ladder).concat([
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [
            el('b', { text: 'Трофеи' }),
            el('span', { text: 'получено ' + trophies + ' из ' + trophyList.length }),
          ]),
          // Полученные сверху: своё ищут первым, к чему тянуться — ниже.
          el('div', { class: 'trophies' }, trophyList.filter(function (t) { return t.earned; })
            .concat(trophyList.filter(function (t) { return !t.earned; })).map(trophyRow)),
          el('div', { class: 'hint', style: 'margin-top:10px', text: 'Печать полученного трофея можно вынести к имени — в «Облике» ниже.' }),
        ]),
      ]),
    ]).concat([lookPanel(me), digestToggle(me), iconCredit()])));
  }

  // Отписка от сводки — одним касанием, без переписки с ботом (P74).
  function digestToggle(me) {
    var on = !me.prefs || me.prefs.weeklyDigest !== false;
    var toggle = el('button', {
      class: 'switch', role: 'switch', 'aria-checked': on ? 'true' : 'false',
      onclick: function () {
        var next = toggle.getAttribute('aria-checked') !== 'true';
        toggle.setAttribute('aria-checked', next ? 'true' : 'false');
        toggle.disabled = true;
        api('/api/prefs', { method: 'POST', body: { weeklyDigest: next } })
          .then(function (reply) { me.prefs = { weeklyDigest: reply.weeklyDigest }; })
          .catch(function () {
            toggle.setAttribute('aria-checked', next ? 'false' : 'true');
            if (tg) tg.showAlert('Не сохранилось, попробуй ещё раз.');
          })
          .then(function () { toggle.disabled = false; });
      },
    }, [el('i')]);
    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in setting' }, [
        el('div', {}, [
          el('div', { class: 'row__name', text: 'Недельная сводка в личку' }),
          el('div', { class: 'row__sub', text: 'что приехало в логово за неделю' }),
        ]),
        toggle,
      ]),
    ]);
  }

  // CC BY требует указать авторов набора там, где его видно, — внизу профиля.
  function iconCredit() {
    return el('div', { class: 'hint', style: 'text-align:center', text: 'Иконки: game-icons.net — Delapouite, Lorc, Skoll · CC BY 3.0' });
  }

  // Последний уровень ступени ведёт не в «уровень 11», а на следующую ступень.
  function nextStepWords(rank, tier, ranks) {
    if (tier && tier.levels && rank.level >= tier.levels) {
      var index = ranks.tiers.indexOf(tier);
      var next = ranks.tiers[index + 1];
      if (next) return 'до ступени «' + next.title + '»';
    }
    return 'до уровня ' + ((rank.level || 1) + 1);
  }

  // Доска почёта грузится отдельно: профиль не ждёт её, место под неё держим сразу.
  function boardSlot() {
    var slot = el('div', {});
    var load = state.board ? Promise.resolve(state.board) : api('/api/board');
    load.then(function (board) {
      state.board = board;
      drawBoard(slot);
    }).catch(function () { slot.remove(); });
    return slot;
  }

  var BOARD_PERIODS = [
    { id: 'week', label: 'Неделя', empty: 'За неделю дел ещё не было. Напиши в группе или сходи в рейд — и ты первый.' },
    { id: 'allTime', label: 'Всё время', empty: 'Дел пока не было ни у кого.' },
  ];

  function drawBoard(slot) {
    var period = BOARD_PERIODS.filter(function (p) { return p.id === (state.boardPeriod || 'week'); })[0];
    var board = state.board[period.id];
    var rows = board.top.map(boardRow);
    if (board.me) rows.push(el('div', { class: 'board__gap', text: '…' }), boardRow(board.me));

    var toggle = el('div', { class: 'segmented', role: 'tablist' }, BOARD_PERIODS.map(function (p) {
      return el('button', {
        role: 'tab',
        'aria-selected': p.id === period.id ? 'true' : 'false',
        text: p.label,
        onclick: function () { state.boardPeriod = p.id; drawBoard(slot); },
      });
    }));

    slot.replaceChildren(el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [el('b', { text: 'Доска почёта' }), toggle]),
        rows.length ? el('div', { class: 'board' }, rows) : el('div', { class: 'hint', text: period.empty }),
        el('div', { class: 'row__sub', style: 'margin-top:10px', text: 'считается опыт за сообщения в группе и рейды' }),
      ]),
    ]));
  }

  function boardRow(row) {
    return el('div', { class: 'board__row' + (row.isMe ? ' board__row--me' : '') }, [
      el('span', { class: 'board__place', 'data-place': String(row.place), text: String(row.place) }),
      framedAvatar({ avatar: row.avatar, name: row.name, frame: row.frame, size: 's' }),
      el('div', { class: 'board__who' }, [
        el('div', { class: 'board__name' }, [seals(row.badges), el('span', { text: row.isMe ? row.name + ' (ты)' : row.name })]),
        el('div', { class: 'row__sub', text: tierTitle(row.tier) + ' · ' + row.level }),
      ]),
      el('b', { class: 'board__xp', text: '+' + grouped(row.xp) }),
    ]);
  }

  // Трофей: печать, что даёт, и либо дата получения, либо как получить.
  function trophyRow(trophy) {
    return el('div', { class: 'trophy' + (trophy.earned ? '' : ' trophy--locked') }, [
      art(SEAL_ART[trophy.key], 'trophy__seal'),
      el('div', { class: 'trophy__body' }, [
        el('div', { class: 'trophy__title', text: trophy.title }),
        el('div', { class: 'trophy__line', text: 'Даёт: ' + trophy.perk }),
        el('div', {
          class: 'trophy__line trophy__status',
          text: trophy.earned
            ? (trophy.earnedAt ? 'Получен ' + longDate(trophy.earnedAt) : 'Получен')
            : 'Как получить: ' + trophy.howTo,
        }),
      ]),
    ]);
  }

  var MONTHS_OF = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

  function longDate(iso) {
    var date = new Date(iso);
    return date.getDate() + '\u00a0' + MONTHS_OF[date.getMonth()] + ' ' + date.getFullYear();
  }

  function tierTitle(name) {
    var tier = ((state.ranks && state.ranks.tiers) || []).filter(function (t) { return t.name === name; })[0];
    return tier ? tier.title : name;
  }

  // Аватар — фото из телеграма; нет фото или оно скрыто — инициалы. Рамка поверх.
  function framedAvatar(opts) {
    var face = opts.avatar
      ? el('img', { class: 'avatar__face', src: opts.avatar, alt: '', loading: 'lazy', draggable: 'false' })
      : el('span', { class: 'avatar__face avatar__face--initials', text: initialsOf(opts.name) });
    return el('div', { class: 'avatar avatar--' + opts.size }, [
      face,
      art(FRAME_ART[opts.frame] || FRAME_ART.wood, 'avatar__frame'),
    ]);
  }

  function initialsOf(name) {
    var clean = String(name || '?').replace(/^@/, '').trim();
    return clean.slice(0, 1).toUpperCase() || '?';
  }

  function seals(badges) {
    if (!badges || badges.length === 0) return null;
    return el('span', { class: 'seals' }, badges.map(function (badge) {
      return art(SEAL_ART[badge], 'seal');
    }));
  }

  // Облик: рамка из пройденных ступеней и печати на витрину. Сохраняется с каждым касанием.
  function lookPanel(me) {
    var look = me.look;
    if (!look) return null;
    var slot = el('div', {});
    // Закрытая рамка, на которую нажали: строка под сеткой объясняет, как её получить.
    var asked = null;

    function frameHint(tiers) {
      var xp = (me.rank && me.rank.xp) || 0;
      var locked = tiers.filter(function (tier) { return look.frames.indexOf(tier.name) < 0; });
      var target = locked.filter(function (tier) { return tier.name === asked; })[0] || null;
      if (target) {
        return 'Откроется на ступени «' + target.title + '» — ещё ' + grouped(target.xpMin - xp) + ' опыта.';
      }
      if (locked.length === 0) return 'Открыты все рамки — носи любую.';
      return 'Новая рамка открывается с каждой ступенью ранга. Следующая — «' + locked[0].title +
        '», ещё ' + grouped(locked[0].xpMin - xp) + ' опыта.';
    }

    function save(next) {
      var before = { frame: look.frame, badges: look.badges };
      look.frame = next.frame;
      look.badges = next.badges;
      draw();
      api('/api/look', { method: 'POST', body: next })
        .then(function (reply) { me.look = reply; look = reply; state.board = null; draw(); })
        .catch(function () {
          look.frame = before.frame;
          look.badges = before.badges;
          draw();
          if (tg) tg.showAlert('Не сохранилось, попробуй ещё раз.');
        });
    }

    function draw() {
      var tiers = ((state.ranks && state.ranks.tiers) || []);
      var frames = tiers.map(function (tier) {
        var open = look.frames.indexOf(tier.name) >= 0;
        var on = look.frame === tier.name;
        return el('button', {
          class: 'pickframe' + (on ? ' pickframe--on' : '') + (open ? '' : ' pickframe--locked'),
          'aria-pressed': on ? 'true' : 'false',
          'aria-label': tier.title + (open ? '' : ' — пока закрыта'),
          onclick: function () {
            if (!open) { asked = tier.name; draw(); return; }
            asked = null;
            if (!on) save({ frame: tier.name, badges: look.badges });
          },
        }, [
          art(FRAME_ART[tier.name], 'pickframe__art'),
          el('span', { class: 'pickframe__name', text: tier.title }),
        ]);
      });

      var earned = look.earned || [];
      var badgeNodes = earned.length
        ? earned.map(function (badge) {
            var on = look.badges.indexOf(badge) >= 0;
            var full = !on && look.badges.length >= look.slots;
            return el('button', {
              class: 'pickseal' + (on ? ' pickseal--on' : ''),
              'aria-pressed': on ? 'true' : 'false',
              disabled: full,
              onclick: function () {
                var next = on
                  ? look.badges.filter(function (b) { return b !== badge; })
                  : look.badges.concat([badge]);
                save({ frame: look.frame, badges: next });
              },
            }, [art(SEAL_ART[badge], 'seal'), el('span', { text: look.badgeTitles[badge] || badge })]);
          })
        : [el('div', { class: 'hint', text: 'Печатей пока нет — их дают трофеи.' })];

      slot.replaceChildren(el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [el('b', { text: 'Облик' }), el('span', { text: 'видно на доске почёта' })]),
          el('div', { class: 'row__sub', text: 'рамка — любая из пройденных ступеней' }),
          el('div', { class: 'pickframes' }, frames),
          el('div', { class: 'hint pickframes__hint' + (asked ? ' pickframes__hint--asked' : ''), text: frameHint(tiers) }),
          el('div', { class: 'row__sub', style: 'margin-top:12px', text: 'печати перед именем — до ' + look.slots }),
          el('div', { class: 'pickseals' }, badgeNodes),
        ]),
      ]));
    }

    draw();
    return slot;
  }

  function loadRanks() {
    if (state.ranks) return Promise.resolve(state.ranks);
    return api('/api/ranks').then(function (ranks) { state.ranks = ranks; return ranks; });
  }

  function grouped(value) {
    // Неразрывный пробел: число не должно переноситься посередине.
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  }

  function stepTitle(tier, range) {
    return el('div', { class: 'step__title' }, [
      art(RANK_ART[tier.name], 'step__emblem'),
      el('div', {}, [el('div', { class: 'step__name', text: tier.title }), el('div', { class: 'step__range', text: range })]),
    ]);
  }

  function ladderPanel(ranks, rank) {
    var xp = rank.xp || 0;
    var nowIndex = 0;
    ranks.tiers.forEach(function (tier, index) { if (tier.name === rank.tier) nowIndex = index; });

    var steps = ranks.tiers.map(function (tier, index) {
      var range = tier.xpMax == null
        ? 'от ' + grouped(tier.xpMin) + ', уровень за ' + grouped(tier.levelStep)
        : grouped(tier.xpMin) + ' – ' + grouped(tier.xpMax + 1);

      if (index < nowIndex) {
        return el('div', { class: 'step step--done' }, [
          stepTitle(tier, range),
          el('span', { class: 'stencil stencil--own', text: 'пройдена' }),
        ]);
      }
      if (index === nowIndex) {
        var span = tier.xpMax == null ? tier.levelStep : tier.xpMax + 1 - tier.xpMin;
        var into = tier.xpMax == null ? (xp - tier.xpMin) % tier.levelStep : xp - tier.xpMin;
        var filled = Math.max(2, Math.min(100, Math.round((into / span) * 100)));
        return el('div', { class: 'step step--now' }, [
          stepTitle(tier, range),
          el('span', { class: 'stencil', text: 'ты здесь · ' + rank.level }),
          el('div', { class: 'xp' }, [el('i', { style: 'width:' + filled + '%' }), el('u'), el('b', { text: grouped(xp) })]),
        ]);
      }
      return el('div', { class: 'step step--future' }, [
        stepTitle(tier, range),
        el('span', { class: 'step__left', text: 'ещё ' + grouped(tier.xpMin - xp) }),
      ]);
    });

    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [el('b', { text: 'Ступени' }), el('span', { text: (nowIndex + 1) + ' из ' + ranks.tiers.length + ' · по ' + ranks.tiers[0].levels + ' уровней' })]),
      ].concat(steps)),
    ]);
  }

  function sourcesPanel(ranks) {
    return el('div', { class: 'panel cut' }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [el('b', { text: 'За что капает опыт' })]),
      ].concat(ranks.sources.map(function (source) {
        return el('div', { class: 'line' }, [
          el('i', {}, [
            document.createTextNode(source.label),
            source.note ? el('span', { class: 'source__note', text: source.note }) : null,
          ]),
          el('b', { text: '+' + grouped(source.xp) }),
        ]);
      }))),
    ]);
  }

  function renderOutsider() {
    show(message(
      'Чужак',
      'Логово закрыто для своих. Витрину видно, брать нельзя — сперва обряд допуска.',
      el('button', {
        class: 'btn cut-s',
        style: 'margin-top:18px',
        onclick: function () {
          if (tg && state.me.botUrl) tg.openTelegramLink(state.me.botUrl);
        },
        text: 'Пройти обряд допуска',
      })
    ));
  }

  // ---------- инвентарь --------------------------------------------------

  function renderBag() {
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' })])]));
    api('/api/bag').then(function (bag) {
      var cells = [];
      var items = bag.items || [];
      for (var slot = 0; slot < (bag.slots || 12); slot++) {
        var item = items[slot];
        if (item) {
          cells.push(el('div', { class: 'slot', 'data-q': item.rarity }, [
            art(ITEM_ART[item.rarity], 'slot__art') || el('div', { class: 'ico-scroll' }),
            el('span', { class: 'slot__n', text: String(item.amount) }),
          ]));
        } else {
          cells.push(el('div', { class: 'slot' }));
        }
      }

      var nodes = [
        el('div', { class: 'panel cut' }, [
          el('div', { class: 'panel__in' }, [
            el('div', { class: 'panel__head' }, [
              el('b', { text: 'Инвентарь' }),
              el('span', { text: items.length + ' из ' + (bag.slots || 12) }),
            ]),
            el('div', { class: 'grid4' }, cells),
          ]),
        ]),
      ];

      items.forEach(function (scroll) {
        var rare = scroll.rarity === 'rare';
        nodes.push(el('div', { class: 'panel cut' }, [
          el('div', { class: 'panel__in' }, [
            el('div', { class: 'panel__head' }, [
              el('b', { text: scroll.title, style: 'color:var(--q-' + scroll.rarity + ')' }),
              el('span', { text: 'в инвентаре · ' + scroll.amount }),
            ]),
            el('div', { class: 'line' }, [el('i', { text: 'Берёт' }), el('b', {
              text: scroll.capStars ? 'кикстартер до ' + stars(scroll.capStars) : 'любой кикстартер',
            })]),
            el('div', { class: 'line' }, [el('i', { text: 'Откуда' }), el('b', {
              text: rare ? 'новая ступень ранга' : 'каждый расширенный месяц',
            })]),
          ]),
        ]));
      });
      nodes.push(el('div', { class: 'hint', text: 'Простой свиток даёт каждый расширенный месяц, редкий — новая ступень ранга.' }));
      show(el('div', { class: 'stack' }, nodes));
      renderNav();
    }).catch(function (err) {
      show(message('Сумка не открылась', errorText(err)));
      renderNav();
    });
  }

  // ---------- кикстартеры ------------------------------------------------

  var KS_PAGE = 30;
  var FILES = ['файл', 'файла', 'файлов'];
  var BACKERS = ['бэкер', 'бэкера', 'бэкеров'];
  var MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  var MONTHS_FULL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
  var KS_SORTS = [
    { id: 'new', label: 'Новые' },
    { id: 'popular', label: 'Популярные' },
    { id: 'cheap', label: 'Дешевле' },
    { id: 'dear', label: 'Дороже' },
  ];

  function campaignMonth(ks, names) {
    if (!ks.launchedAt) return '';
    var date = new Date(ks.launchedAt);
    return names[date.getUTCMonth()] + ' ' + date.getUTCFullYear();
  }

  // Неизвестное (нет даты или бэкеров) уходит в хвост и держит прежний порядок: sort устойчив.
  function knownFirst(pick) {
    return function (left, right) {
      var first = pick(left);
      var second = pick(right);
      if (first === null || second === null) return (first === null) - (second === null);
      return second - first;
    };
  }

  function sortKickstarters(pool, order) {
    var sorted = pool.slice();
    if (order === 'cheap') return sorted.sort(function (left, right) { return left.cost - right.cost; });
    if (order === 'dear') return sorted.sort(function (left, right) { return right.cost - left.cost; });
    if (order === 'popular') return sorted.sort(knownFirst(function (ks) { return ks.backers; }));
    return sorted.sort(knownFirst(function (ks) { return ks.launchedAt ? Date.parse(ks.launchedAt) : null; }));
  }

  function scrollWord(kind) {
    return kind === 'rare' ? 'редкий свиток' : 'простой свиток';
  }

  // Список перечитывается с сервера: после выкупа кикстартер переезжает из каталога в «Мои».
  function renderKickstarters() {
    state.tab = 'kickstarters';
    busy('Несу список…');
    renderNav();
    api('/api/kickstarters').then(function (data) {
      if (state.tab !== 'kickstarters') return;
      state.ks = {
        data: data, view: (state.ks && state.ks.view) || 'catalog', sort: (state.ks && state.ks.sort) || 'new',
        query: '', shown: KS_PAGE,
      };
      drawKickstarters();
      var asked = (data.items || []).filter(function (ks) { return ks.id === state.ksAsked; })[0];
      state.ksAsked = null;
      if (asked) openKickstarter(asked);
    }).catch(function (err) {
      var text = err && err.message === 'locked'
        ? 'Кикстартеры открыты только своим.'
        : errorText(err);
      show(el('div', { class: 'stack' }, [message('Кикстартеры', text)]));
      renderNav();
    });
  }

  function goKickstarters() {
    state.tab = 'kickstarters';
    drawKickstarters();
    window.scrollTo(0, state.ks.scrollY || 0);
  }

  function kickstarterRow(ks) {
    var action = ks.owned
      ? el('button', {
          class: 'ks__go ks__go--send', type: 'button', text: 'Прислать файлы',
          onclick: function (event) { event.stopPropagation(); resendFiles(ks); },
        })
      : el('button', {
          class: 'ks__go', type: 'button', text: stars(ks.cost), 'aria-label': 'Выкупить за ' + stars(ks.cost),
          onclick: function (event) { event.stopPropagation(); chooseKickstarterPayment(ks); },
        });
    return el('div', { class: 'ks cut-s', role: 'button', tabindex: '0', onclick: function () { openKickstarter(ks); } }, [
      ks.cover ? picture(ks.cover, 'ks__art ks__art--cover') : el('div', { class: 'ks__art' }, [el('u')]),
      el('div', { class: 'ks__body' }, [
        el('div', { class: 'ks__name', text: ks.name }),
        ks.creator || ks.launchedAt
          ? el('div', { class: 'ks__sub', text: [ks.creator, campaignMonth(ks, MONTHS_SHORT)].filter(Boolean).join(' · ') })
          : null,
        !ks.owned && ks.scroll ? el('div', { class: 'ks__scroll ks__scroll--' + ks.scroll, text: 'хватит свитка: ' + (ks.scroll === 'rare' ? 'редкий' : 'простой') }) : null,
      ]),
      action,
    ]);
  }

  function drawKickstarters() {
    var view = state.ks;
    var all = view.data.items || [];
    var mine = all.filter(function (ks) { return ks.owned; }).sort(knownFirst(function (ks) {
      return ks.ownedAt ? Date.parse(ks.ownedAt) : null;
    }));
    var catalog = sortKickstarters(all.filter(function (ks) { return !ks.owned; }), view.sort);
    if (all.length === 0) {
      show(el('div', { class: 'stack' }, [message('Пусто', 'Открытых кикстартеров пока нет.')]));
      return renderNav();
    }

    var list = el('div', { class: 'stack' });
    function fill() {
      var pool = view.view === 'mine' ? mine : catalog;
      var needle = view.query.trim().toLowerCase();
      var found = needle
        ? pool.filter(function (ks) { return (ks.name + ' ' + (ks.creator || '')).toLowerCase().indexOf(needle) !== -1; })
        : pool;
      var nodes = found.slice(0, view.shown).map(kickstarterRow);
      if (found.length === 0) {
        nodes.push(el('div', { class: 'hint', text: needle
          ? 'Ничего не нашлось.'
          : view.view === 'mine' ? 'Пока ничего не выкуплено. Выкупленные лягут сюда, файлы можно будет запросить ещё раз.' : 'Всё, что было в каталоге, уже твоё.' }));
      }
      if (found.length > view.shown) {
        nodes.push(el('button', {
          class: 'btn btn--ghost btn--sm cut-s', type: 'button', text: 'Показать ещё ' + Math.min(KS_PAGE, found.length - view.shown),
          onclick: function () { view.shown += KS_PAGE; fill(); },
        }));
      }
      list.replaceChildren.apply(list, nodes);
    }

    var input = el('input', {
      class: 'seek', type: 'search', 'aria-label': 'Найти кикстартер',
      placeholder: view.view === 'mine' ? 'Найти среди своих' : 'Найти кикстартер или студию',
      autocomplete: 'off', enterkeyhint: 'search',
      oninput: function () { view.query = input.value; view.shown = KS_PAGE; fill(); },
    });
    input.value = view.query;

    var tabs = [
      { id: 'catalog', label: 'Каталог · ' + catalog.length },
      { id: 'mine', label: 'Мои · ' + mine.length },
    ];
    var scrolls = view.data.scrolls.common + view.data.scrolls.rare;
    show(el('div', { class: 'stack' }, [
      el('div', { class: 'panel__head', style: 'padding:0 2px' }, [
        el('b', { text: 'Кикстартеры' }),
        el('span', { text: count(scrolls, ['свиток', 'свитка', 'свитков']) }),
      ]),
      el('div', { class: 'segmented segmented--wide', role: 'tablist' }, tabs.map(function (tab) {
        return el('button', {
          type: 'button', role: 'tab', 'aria-selected': tab.id === view.view ? 'true' : 'false', text: tab.label,
          onclick: function () {
            if (view.view === tab.id) return;
            haptic('select');
            view.view = tab.id;
            view.query = '';
            view.shown = KS_PAGE;
            drawKickstarters();
          },
        });
      })),
      input,
      view.view === 'catalog' ? el('div', { class: 'segmented segmented--wide ks__sort', role: 'group', 'aria-label': 'Порядок' }, KS_SORTS.map(function (sort) {
        return el('button', {
          type: 'button', 'aria-pressed': sort.id === view.sort ? 'true' : 'false', text: sort.label,
          onclick: function () {
            if (view.sort === sort.id) return;
            haptic('select');
            view.sort = sort.id;
            view.shown = KS_PAGE;
            drawKickstarters();
          },
        });
      })) : null,
      list,
    ]));
    fill();
    renderNav();
  }

  // Карточка: что это за кикстартер, сколько в нём файлов и чем его взять.
  function openKickstarter(ks) {
    state.ks.scrollY = window.scrollY;
    state.tab = 'kickstarter';
    window.scrollTo(0, 0);

    var campaign = [
      campaignMonth(ks, MONTHS_FULL),
      ks.backers !== null ? count(ks.backers, BACKERS) : '',
    ].filter(Boolean).join(', ');
    var facts = [
      campaign ? 'Кампания: ' + campaign : null,
      ks.files > 0 ? count(ks.files, FILES) + ' — придут в личку от бота' : 'Файлов старейшина ещё не приложил',
    ];
    facts = facts.filter(Boolean);
    if (ks.owned) facts.push('Уже твой: файлы можно запросить сколько угодно раз');
    else if (ks.scroll) facts.push('Можно отдать ' + scrollWord(ks.scroll) + ' вместо звёзд');
    else if (ks.needs) facts.push('Берётся и свитком: нужен ' + (ks.needs === 'rare' ? 'редкий' : 'простой или редкий'));

    var mainText = ks.owned ? 'Прислать файлы' : 'Выкупить за ' + stars(ks.cost);
    var mainAction = ks.owned
      ? function () { resendFiles(ks); }
      : function () { payKickstarter(ks); };

    var nodes = [
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          ks.cover ? picture(ks.cover, 'kscard__cover') : null,
          el('div', { class: 'kscard__name', text: ks.name }),
          ks.creator ? el('div', { class: 'ks__sub', text: ks.creator }) : null,
          ks.blurb ? el('div', { class: 'kscard__blurb', lang: 'en', text: ks.blurb }) : null,
          ks.owned ? null : el('div', { class: 'price kscard__price', text: stars(ks.cost) }),
        ].concat(facts.map(function (line) {
          return el('div', { class: 'pick__prop' }, [el('u', { text: '+' }), el('span', { text: line })]);
        }))),
      ]),
    ];
    var native = setMain({ text: mainText, onClick: mainAction });
    if (!native) nodes.push(el('button', { class: 'btn cut-s', type: 'button', text: mainText, onclick: mainAction }));
    if (!ks.owned && ks.scroll) {
      nodes.push(el('button', {
        class: 'btn btn--ghost btn--sm cut-s', type: 'button', text: 'Отдать ' + scrollWord(ks.scroll),
        onclick: function () { confirmScroll(ks); },
      }));
    }
    if (ks.link) {
      nodes.push(el('button', {
        class: 'btn btn--ghost btn--sm cut-s kscard__link', type: 'button',
        onclick: function () { openOutside(ks.link); },
      }, [el('span', { text: 'Страница кампании' }), outIcon()]));
    }
    var back = backFallback('« Назад к списку', goKickstarters);
    if (back) nodes.push(back);

    // show() сбрасывает кнопки телеграма: свои ставим заново после него.
    show(el('div', { class: 'stack' }, nodes));
    setBack(goKickstarters);
    setMain({ text: mainText, onClick: mainAction });
    hideNav();
  }

  function confirmScroll(ks) {
    if (!tg) return;
    tg.showConfirm('Отдать ' + scrollWord(ks.scroll) + ' за «' + ks.name + '»? Назад он не вернётся.', function (ok) {
      if (ok) buyKickstarterWithScroll(ks);
    });
  }

  // С карточки платят без лишнего вопроса: окно оплаты телеграма само спросит подтверждение.
  function payKickstarter(ks) {
    if (!tg || !tg.openInvoice) {
      if (tg) tg.showAlert('Оплата звёздами доступна только из телеграма.');
      return;
    }
    busy('Открываю оплату…');
    api('/api/buy/kickstarter', { method: 'POST', body: { id: ks.id } })
      .then(function (reply) {
        tg.openInvoice(reply.url, function (status) {
          if (status === 'paid') {
            haptic('success');
            tg.showAlert('Готово. Файлы придут в личку от бота.');
            state.ks.view = 'mine';
          } else if (status === 'failed') {
            haptic('error');
            tg.showAlert('Оплата не прошла. Попробуй ещё раз.');
          }
          renderKickstarters();
        });
      })
      .catch(function (err) {
        alertError(err);
        renderKickstarters();
      });
  }

  // Свиток есть — гоблин выбирает, чем платить. Нет — сразу звёзды.
  function chooseKickstarterPayment(ks) {
    if (!tg) return;
    if (!ks.scroll) return buyKickstarterWithStars(ks);
    tg.showPopup({
      title: ks.name,
      message: 'Уйдёт ' + (ks.scroll === 'rare' ? 'редкий' : 'простой') + ' свиток, назад он не вернётся. Или звёздами — ' + stars(ks.cost) + '.',
      buttons: [
        { id: 'scroll', type: 'default', text: 'Отдать свиток' },
        { id: 'stars', type: 'default', text: 'Звёздами' },
        { type: 'cancel' },
      ],
    }, function (choice) {
      if (choice === 'scroll') buyKickstarterWithScroll(ks);
      else if (choice === 'stars') buyKickstarterWithStars(ks);
    });
  }

  function buyKickstarterWithScroll(ks) {
    busy('Отдаю свиток…');
    api('/api/kickstarter/scroll', { method: 'POST', body: { id: ks.id } })
      .then(function (reply) {
        tg.showAlert(deliveryText(reply, reply.status === 'already_owned'
          ? 'Он уже твой, свиток цел.'
          : 'Свиток ушёл, кикстартер твой.'));
        renderKickstarters();
      })
      .catch(function (err) {
        alertError(err);
        renderKickstarters();
      });
  }

  function buyKickstarterWithStars(ks) {
    tg.showConfirm('Взять «' + ks.name + '» за ' + stars(ks.cost) + '?', function (ok) {
      if (!ok) return;
      busy('Открываю оплату…');
      api('/api/buy/kickstarter', { method: 'POST', body: { id: ks.id } })
        .then(function (reply) {
          tg.openInvoice(reply.url, function (status) {
            if (status === 'paid') {
              haptic('success');
              tg.showAlert('Готово. Файлы придут в личку от бота.');
            }
            renderKickstarters();
          });
        })
        .catch(function (err) {
          alertError(err);
          renderKickstarters();
        });
    });
  }

  function resendFiles(ks) {
    if (!tg) return;
    tg.showConfirm('Прислать файлы «' + ks.name + '» в личку ещё раз?', function (ok) {
      if (!ok) return;
      api('/api/kickstarter/files', { method: 'POST', body: { id: ks.id } })
        .then(function (reply) { tg.showAlert(deliveryText(reply, '')); })
        .catch(alertError);
    });
  }

  // Покупка уже записана, даже если файлы не дошли, — говорим прямо, что делать.
  function deliveryText(reply, lead) {
    var prefix = lead ? lead + ' ' : '';
    if (reply.total === 0) return prefix + 'Файлов старейшина ещё не приложил — пришлю, когда появятся.';
    if (reply.sent === reply.total) return prefix + 'Файлы в личке от бота.';
    if (reply.sent === 0) return prefix + 'Файлы не дошли: напиши боту /start и нажми на кикстартер ещё раз.';
    return prefix + 'Дошло ' + reply.sent + ' из ' + reply.total + ' файлов — нажми на кикстартер ещё раз.';
  }

  function busy(note) {
    show(el('div', { class: 'center' }, [el('div', {}, [el('div', { class: 'spinner' }), el('p', { text: note })])]));
  }

  // ---------- рейды ------------------------------------------------------

  function raidPrice(raid) {
    var symbol = { XTR: '★', RUB: '₽', USD: '$', EUR: '€' }[raid.currency] || raid.currency;
    return String(raid.price).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ' + symbol;
  }

  function raidDate(raid) {
    if (!raid.endDate) return null;
    var parts = raid.endDate.split('-');
    return 'до ' + parts[2] + '.' + parts[1];
  }

  // Панель в архивах: открытые рейды, чтобы сбор было видно без отдельной вкладки.
  function raidsPanel(raids) {
    var open = raids.filter(function (raid) { return raid.status === 'open'; });
    if (open.length === 0) return null;
    var first = open[0];
    var date = raidDate(first);
    return el('div', { class: 'panel cut', onclick: function () { openRaids(first.id); } }, [
      el('div', { class: 'panel__in' }, [
        el('div', { class: 'panel__head' }, [
          el('b', { text: open.length > 1 ? 'Собираются рейды' : 'Собирается рейд' }),
          date ? el('span', { class: 'stencil stencil--alert', text: date }) : el('span', { text: 'идёт ' + first.crew.length }),
        ]),
        el('div', { class: 'raid__title', text: first.title }),
        el('div', { class: 'raid__crew', text: crewLine(first) + (open.length > 1 ? ' · и ещё ' + (open.length - 1) : '') }),
        el('button', { class: 'btn btn--ghost btn--sm cut-s', style: 'margin-top:11px', text: first.joined ? 'Ты в рейде — открыть' : 'Посмотреть рейд' }),
      ]),
    ]);
  }

  function crewLine(raid) {
    var count = raid.crew.length;
    if (count === 0) return 'пока никого';
    return 'идёт ' + count + (raid.joined ? ', и ты' : '');
  }

  function openRaids(focusId) {
    state.tab = 'raids';
    window.scrollTo(0, 0);
    state.raidId = focusId || null;
    draw();
  }

  function renderRaids() {
    busy('Смотрю, кто собирается…');
    api('/api/raids').then(function (data) {
      state.raids = data.raids || [];
      var raid = state.raids.filter(function (r) { return r.id === state.raidId; })[0]
        || state.raids.filter(function (r) { return r.status === 'open'; })[0];
      if (!raid) {
        show(el('div', { class: 'stack' }, [
          message('Рейдов нет', 'Сейчас никто не собирает. Можешь начать первым.', botButton('Собрать свой рейд', 'raid_new')),
          backButton(),
        ]));
        setBack(goShelf);
        return renderNav();
      }
      renderRaid(raid);
    }).catch(function (err) {
      show(el('div', { class: 'stack' }, [message('Рейды', lockedText(err, 'Рейды открыты только своим.')), backButton()]));
      setBack(goShelf);
      renderNav();
    });
  }

  function renderRaid(raid) {
    // Другой рейд — с начала страницы; тот же после «иду / не иду» — без прыжка.
    if (state.raidId !== raid.id) window.scrollTo(0, 0);
    state.raidId = raid.id;
    var date = raidDate(raid);
    var open = raid.status === 'open';
    var others = state.raids.filter(function (r) { return r.id !== raid.id && r.status === 'open'; });
    var past = state.raids.filter(function (r) { return r.status !== 'open' && r.id !== raid.id; });

    var nodes = [
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [
            el('b', { text: raid.title }),
            open
              ? (date ? el('span', { class: 'stencil stencil--alert', text: date }) : null)
              : el('span', { class: 'stencil stencil--lock', text: raidStatusWord(raid.status) }),
          ]),
          raid.description ? el('div', { class: 'lead', text: raid.description }) : null,
          el('div', { class: 'line', style: 'margin-top:6px' }, [el('i', { text: 'Взнос' }), el('div', { class: 'price price--sm', text: raidPrice(raid) })]),
          el('div', { class: 'line' }, [el('i', { text: 'Собирает' }), el('b', { text: raid.isOrganizer ? 'ты' : raid.organizer })]),
          el('div', { class: 'line' }, [el('i', { text: 'За участие' }), el('b', { text: '+25 опыта' })]),
        ]),
      ]),
      el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [el('b', { text: 'Кто идёт' }), el('span', { text: String(raid.crew.length) })]),
          raid.crew.length
            ? el('div', { class: 'crew' }, raid.crew.map(function (name) { return el('i', { text: initials(name), title: name }); }))
            : el('div', { class: 'hint', text: 'Пока никого. Первый задаёт тон.' }),
        ]),
      ]),
    ];

    if (open && !raid.joined) {
      nodes.push(el('button', { class: 'btn cut-s', text: 'Войти в долю', onclick: function (event) { raidAction(event.currentTarget, 'join', raid); } }));
    }
    if (open && raid.joined) {
      nodes.push(el('button', { class: 'btn btn--ghost btn--sm cut-s', text: 'Выйти из рейда', onclick: function (event) { raidAction(event.currentTarget, 'leave', raid); } }));
    }
    if (raid.link) {
      nodes.push(el('button', { class: 'btn btn--ghost btn--sm cut-s', text: 'Что берём — страница набора', onclick: function () { if (tg) tg.openLink(raid.link); } }));
    }
    if (raid.chatUrl) {
      nodes.push(el('button', { class: 'btn btn--ghost btn--sm cut-s', text: 'Карточка в группе', onclick: function () { if (tg) tg.openTelegramLink(raid.chatUrl); } }));
    }
    nodes.push(el('div', { class: 'hint', style: 'text-align:center', text: raid.isOrganizer ? 'Договариваются в группе логова.' : 'Договариваются в группе логова. Завершает и отменяет рейд организатор.' }));
    if (raid.isOrganizer && (open || raid.status === 'closed')) nodes.push(botButton('Завершить или отменить рейд', 'raid_' + raid.id));
    else nodes.push(botButton('Собрать свой рейд', 'raid_new'));

    if (others.length) {
      nodes.push(el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [el('b', { text: 'Ещё собираются' }), el('span', { text: String(others.length) })]),
        ].concat(others.map(function (other) {
          return el('div', { class: 'line', onclick: function () { renderRaid(other); } }, [el('i', { text: other.title }), el('b', { text: crewLine(other) })]);
        }))),
      ]));
    }
    if (past.length) {
      nodes.push(el('div', { class: 'panel cut' }, [
        el('div', { class: 'panel__in' }, [
          el('div', { class: 'panel__head' }, [el('b', { text: 'Твои прошлые рейды' }), el('span', { text: String(past.length) })]),
        ].concat(past.map(function (old) {
          return el('div', { class: 'line', onclick: function () { renderRaid(old); } }, [el('i', { text: old.title }), el('b', { text: raidStatusWord(old.status) })]);
        }))),
      ]));
    }
    nodes.push(backButton());
    show(el('div', { class: 'stack' }, nodes.filter(Boolean)));
    setBack(goShelf);
    renderNav();
  }

  function raidStatusWord(status) {
    return { completed: 'дошли', closed: 'сбор закрыт', cancelled: 'отменён', open: 'идёт сбор' }[status] || status;
  }

  function initials(name) {
    var words = String(name).trim().split(/\s+/);
    return ((words[0] || '?').charAt(0) + (words[1] ? words[1].charAt(0) : (words[0] || '').charAt(1))).toUpperCase();
  }

  function raidAction(button, kind, raid) {
    var label = button.textContent;
    button.disabled = true;
    button.textContent = kind === 'join' ? 'Вписываю…' : 'Вычёркиваю…';
    api('/api/raid/' + kind, { method: 'POST', body: { id: raid.id } })
      .then(function (reply) {
        state.raids = state.raids.map(function (r) { return r.id === reply.raid.id ? reply.raid : r; });
        if (kind === 'join' && reply.result === 'joined') {
          api('/api/me').then(function (me) { state.me = me; drawRank(); }).catch(function () {});
        }
        renderRaid(reply.raid);
      })
      .catch(function (err) {
        button.disabled = false;
        button.textContent = label;
        alertError(err);
      });
  }

  // Рейды открываются из архивов: «назад» ведёт туда. Ставится после show().
  function backButton() {
    return backFallback('« Назад в архивы', goShelf);
  }

  function lockedText(err, lockedMessage) {
    return err && err.message === 'locked' ? lockedMessage : errorText(err);
  }

  function renderNav() {
    drawDueBar();
    var old = document.querySelector('.navbar');
    if (!state.me || !state.me.approved) {
      if (old) old.remove();
      document.body.classList.remove('has-nav');
      return;
    }

    var ids = ['shelf', 'sheet'];
    ids.push('collections', 'bag', 'kickstarters');
    var key = ids.join(',');

    if (old && old.getAttribute('data-tabs') === key) {
      [].forEach.call(old.querySelectorAll('button'), function (button) {
        button.setAttribute('aria-current', button.getAttribute('data-tab') === navSection() ? 'true' : 'false');
      });
      return;
    }
    if (old) old.remove();
    var labels = { shelf: 'Архивы', sheet: 'Профиль', collections: 'Коллекции', bag: 'Инвентарь', kickstarters: 'Кикстартеры' };
    // Панель закреплена внизу экрана: на длинной странице до неё не надо долистывать.
    document.body.classList.add('has-nav');
    document.body.appendChild(el('nav', { class: 'navbar', 'data-tabs': key }, ids.map(function (id) {
      return tabButton(id, labels[id]);
    })));
  }

  // Месяц и рейды открываются из архивов — внутри них подсвечены «Архивы».
  function navSection() {
    return { month: 'shelf', raids: 'shelf', raid: 'shelf', collection: 'collections', kickstarter: 'kickstarters' }[state.tab] || state.tab;
  }

  function tabButton(id, label) {
    return el('button', {
      'data-tab': id,
      'aria-current': navSection() === id ? 'true' : 'false',
      onclick: function () {
        // Повторное касание активной вкладки — наверх, как в любом приложении.
        if (state.tab === id) return window.scrollTo({ top: 0, behavior: 'smooth' });
        state.tab = id;
        // Новая вкладка открывается сверху, а не с середины прошлой страницы.
        window.scrollTo(0, 0);
        draw();
      },
    }, [tabIcon(id), el('span', { class: 'navbar__label', text: label })]);
  }

  // Разметка иконок — статичные строки из icons.js, пользовательских данных в них нет.
  function tabIcon(id) {
    var set = window.LAIR_ICONS;
    if (!set || !set.icons[id]) return null;
    var holder = el('span', { class: 'navbar__icon navbar__icon--' + set.kind, 'aria-hidden': 'true' });
    holder.innerHTML = '<svg viewBox="' + set.viewBox + '">' + set.icons[id] + '</svg>';
    return holder;
  }

  function draw() {
    if (!state.me) return;
    if (!state.me.approved) return renderOutsider();
    if (state.tab === 'sheet') renderSheet();
    else if (state.tab === 'bag') renderBag();
    else if (state.tab === 'kickstarters') renderKickstarters();
    else if (state.tab === 'collections') renderCollections();
    else if (state.tab === 'raids') renderRaids();
    else renderShelf();
    renderNav();
  }

  // ---------- вход -------------------------------------------------------

  // Куда зайти: бот кладёт раздел в адрес (?go=raids), ссылка из группы — в start_param.
  // Срабатывает один раз, дальше человек ходит сам.
  var landing = new URLSearchParams(window.location.search).get('go')
    || (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';

  function land() {
    var target = landing;
    landing = '';
    var card = /^(raid|ks)_(\d+)$/.exec(target);
    if (!state.me.approved) return draw();
    if (card && card[1] === 'raid') return openRaids(Number(card[2]));
    if (card) state.ksAsked = Number(card[2]);
    if (target === 'month') {
      var month = (state.shelf.months || []).filter(function (item) { return item.isCurrent; })[0];
      if (month) return openMonth(month);
    }
    if (card || target === 'kickstarters') state.tab = 'kickstarters';
    else if (['sheet', 'collections', 'bag', 'raids'].indexOf(target) !== -1) state.tab = target;
    draw();
  }

  function boot() {
    if (!tg || !tg.initData) {
      return show(message(
        'Только из телеграма',
        'Эта страница живёт внутри телеграма: открой её кнопкой у бота.'
      ));
    }

    tg.ready();
    tg.expand();

    api('/api/auth', { method: 'POST', body: { initData: tg.initData } })
      .then(function (auth) {
        state.token = auth.token;
        // Владелец сперва выбирает, чьими глазами смотреть; остальным — сразу логово.
        if (auth.canViewAs) return renderViewPicker();
        return Promise.all([api('/api/me'), api('/api/shelf')]).then(function (results) {
          state.me = results[0];
          state.shelf = results[1];
          drawRank();
          land();
        });
      })
      .catch(function (err) {
        show(message(
          'Не пускает',
          errorText(err)
        ));
      });
  }

  boot();
})();
