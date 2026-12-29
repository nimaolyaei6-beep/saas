const TOKEN_STORAGE_KEY = 'event_saas_access_token';
const BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');

let onUnauthorizedHandler = null;

export function setUnauthorizedHandler(handler) {
  onUnauthorizedHandler = handler;
}

export function getStoredToken() {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'UNKNOWN_ERROR', details = null, path = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.path = path;
  }
}

function formatBackendError(payload, fallbackStatus) {
  const errObj = payload?.error;
  if (errObj && typeof errObj === 'object') {
    const details = errObj.details ?? null;
    let message = errObj.message || 'درخواست با خطا مواجه شد.';
    if (Array.isArray(details) && details.length > 0) {
      const detailTexts = details
        .map((item) => (typeof item === 'string' ? item : item?.message || JSON.stringify(item)))
        .filter(Boolean);
      if (detailTexts.length > 0 && !message.includes(detailTexts[0])) {
        message = `${message} (${detailTexts.join('؛ ')})`;
      }
    }
    return new ApiError(message, {
      status: fallbackStatus,
      code: errObj.code || `HTTP_${fallbackStatus}`,
      details,
      path: payload?.path ?? null,
    });
  }

  return new ApiError(
    typeof payload?.message === 'string'
      ? payload.message
      : `درخواست با کد وضعیت ${fallbackStatus} ناموفق بود.`,
    { status: fallbackStatus, code: `HTTP_${fallbackStatus}` },
  );
}

export async function apiRequest(path, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    auth = true,
    skipUnauthorizedHandler = false,
    signal,
  } = options;

  const url = `${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  const reqHeaders = { Accept: 'application/json', ...headers };

  if (body !== undefined && body !== null) {
    reqHeaders['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = getStoredToken();
    if (token) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (networkErr) {
    if (networkErr?.name === 'AbortError') throw networkErr;
    throw new ApiError(
      'ارتباط با درگاه API برقرار نشد. لطفاً اتصال و اجرای API Gateway روی پورت ۳۰۰۰ را بررسی کنید.',
      { status: 0, code: 'NETWORK_ERROR' },
    );
  }

  if (response.status === 204) {
    return null;
  }

  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const apiErr = formatBackendError(payload, response.status);
    if (response.status === 401 && auth && !skipUnauthorizedHandler && onUnauthorizedHandler) {
      onUnauthorizedHandler(apiErr);
    }
    throw apiErr;
  }

  if (payload && typeof payload === 'object' && payload.success === true && 'data' in payload) {
    return payload.data;
  }

  return payload;
}

export const api = {
  get: (path, options) => apiRequest(path, { ...options, method: 'GET' }),
  post: (path, body, options) => apiRequest(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => apiRequest(path, { ...options, method: 'PATCH', body }),
  put: (path, body, options) => apiRequest(path, { ...options, method: 'PUT', body }),
  delete: (path, options) => apiRequest(path, { ...options, method: 'DELETE' }),
};
