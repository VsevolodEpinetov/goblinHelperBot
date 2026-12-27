/* Каким путём ходить за данными: через прокси в Москве или напрямую к серверу.

   Страница всегда открывается через Москву: этот путь работает и без VPN. С VPN он лишний
   крюк, поэтому параллельно со входом пробуем прямой домен и, если он отвечает, берём
   оттуда чтение и картинки. Действия (POST) сюда не попадают: оборванную покупку нельзя
   повторить другим путём, не рискуя задвоить её. */

(function () {
  'use strict';

  var PROBE_TIMEOUT_MS = 3000;
  var READ_TIMEOUT_MS = 5000;

  var meta = document.querySelector('meta[name="lair-direct"]');
  var origin = meta ? meta.content : '';
  var isDirect = false;

  // Срок держим и на теле ответа: из РФ соединение открывается, а данные замирают на середине.
  function readText(path, options) {
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, options.timeoutMs);
    return fetch(origin + path, { headers: options.headers || {}, signal: abort.signal })
      .then(function (response) {
        return response.text().then(function (text) {
          return { ok: response.ok, status: response.status, text: text };
        });
      })
      .finally(function () { clearTimeout(timer); });
  }

  function mediaUrl(src) {
    return isDirect && src.indexOf('/media/') === 0 ? origin + src : src;
  }

  function restoreImage(image) {
    image.setAttribute('src', image.getAttribute('src').slice(origin.length));
  }

  function isDirectImage(node) {
    return node.tagName === 'IMG' && (node.getAttribute('src') || '').indexOf(origin + '/media/') === 0;
  }

  function leaveDirect() {
    if (!isDirect) return;
    isDirect = false;
    Array.prototype.forEach.call(document.images, function (image) {
      if (isDirectImage(image) && !(image.complete && image.naturalWidth)) restoreImage(image);
    });
  }

  // null — прямого пути нет или он отвалился: вызвавший идёт обычным.
  function read(path, headers) {
    if (!isDirect) return Promise.resolve(null);
    return readText(path, { headers: headers, timeoutMs: READ_TIMEOUT_MS }).then(function (reply) {
      // 5xx может быть от nginx прямого домена, а не от логова: пусть ответит обычный путь.
      if (reply.status >= 500) throw new Error('unavailable');
      return { ok: reply.ok, data: JSON.parse(reply.text) };
    }).catch(function () {
      leaveDirect();
      return null;
    });
  }

  if (origin) {
    // На фазе погружения: раньше обработчиков самой картинки, которые ставят заглушку.
    document.addEventListener('error', function (event) {
      if (!isDirectImage(event.target)) return;
      event.stopImmediatePropagation();
      restoreImage(event.target);
    }, true);

    readText('/route-probe', { timeoutMs: PROBE_TIMEOUT_MS }).then(function (reply) {
      isDirect = reply.ok && reply.text.length === Number(meta.getAttribute('data-probe-size'));
    }).catch(function () {});
  }

  window.LAIR_ROUTE = { read: read, mediaUrl: mediaUrl, isDirect: function () { return isDirect; } };
})();
