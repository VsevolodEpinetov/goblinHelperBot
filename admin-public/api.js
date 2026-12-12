/**
 * Запросы к серверу админки. Заголовок x-lair-admin обязателен для POST:
 * без него сервер считает запрос подделкой с чужой страницы.
 */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { cache: 'no-store', credentials: 'same-origin', ...options });
  } catch {
    throw new ApiError(0, 'offline', 'Нет связи с сервером');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, body.error ?? 'error', body.message ?? `Сервер ответил ${response.status}`);
  return body;
}

export const get = (path) => request(path);

/** Тело-Blob уходит как есть (картинка обложки), всё остальное — JSON. */
export const post = (path, body) =>
  request(path, {
    method: 'POST',
    headers: { 'content-type': body instanceof Blob ? body.type : 'application/json', 'x-lair-admin': '1' },
    body: body instanceof Blob ? body : JSON.stringify(body ?? {}),
  });
