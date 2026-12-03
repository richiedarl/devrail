/**
 * DevTrail Stack Exchange Service
 * Interacts with the Stack Exchange API v2.3 advanced search endpoint.
 * Docs: https://api.stackexchange.com/docs/advanced-search
 */

const STACK_EXCHANGE_API_BASE = 'https://api.stackexchange.com/2.3';
const DEFAULT_PAGE_SIZE = 18;
const REQUEST_TIMEOUT_MS = 18000;

// Client-side rate-limit / backoff tracking
let backoffUntilTimestamp = 0;
let lastQuotaRemaining = null;

/**
 * Searches for programming questions on Stack Overflow via Stack Exchange API v2.3.
 * 
 * @param {Object} params - Search options
 * @param {string} [params.query=''] - Keyword search string
 * @param {string} [params.tag=''] - Tag filter (e.g. 'javascript', 'python', 'css')
 * @param {string} [params.sort='activity'] - Sort criteria ('activity', 'votes', 'creation', 'relevance')
 * @param {string} [params.order='desc'] - Sort order ('desc' or 'asc')
 * @param {number} [params.page=1] - Page number (1-indexed)
 * @param {number} [params.pageSize=DEFAULT_PAGE_SIZE] - Items per page
 * @param {AbortSignal} [params.signal] - Optional external abort signal
 * @returns {Promise<{items: Array, totalCount: number, quotaRemaining: number|null, hasMore: boolean}>}
 */
export async function searchQuestions({
  query = '',
  tag = '',
  sort = 'relevance',
  order = 'desc',
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
  signal
} = {}) {
  // Check if API backoff is currently active
  const now = Date.now();
  if (now < backoffUntilTimestamp) {
    const waitSeconds = Math.ceil((backoffUntilTimestamp - now) / 1000);
    throw new Error(`Stack Exchange API throttling active. Please wait ${waitSeconds}s before requesting again.`);
  }

  const trimmedQuery = String(query ?? '').trim();
  const trimmedTag = String(tag ?? '').trim().toLowerCase().replace(/^#/, '');
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number.parseInt(pageSize, 10) || DEFAULT_PAGE_SIZE));

  const searchParams = new URLSearchParams({
    site: 'stackoverflow',
    order: order,
    sort: sort,
    page: String(safePage),
    pagesize: String(safePageSize),
    filter: 'default' // returns standard fields: question_id, title, tags, score, answer_count, is_answered, link, owner
  });

  if (trimmedQuery) {
    searchParams.set('q', trimmedQuery);
  }

  if (trimmedTag) {
    searchParams.set('tagged', trimmedTag);
  }

  // If neither query nor tag is specified, default to popular recent questions
  if (!trimmedQuery && !trimmedTag) {
    searchParams.set('sort', 'votes');
    searchParams.set('tagged', 'javascript');
  }

  const url = `${STACK_EXCHANGE_API_BASE}/search/advanced?${searchParams.toString()}`;

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const response = await fetch(url, { signal: controller.signal });

    if (!response.ok) {
      const errorData = await response.json().catch(() => null);
      if (errorData && typeof errorData === 'object') {
        if (errorData.error_id === 502 || response.status === 429) {
          const cooldownSec = typeof errorData.backoff === 'number' && errorData.backoff > 0 ? errorData.backoff : 10;
          backoffUntilTimestamp = Date.now() + (cooldownSec * 1000);
        }
        if (errorData.error_id) {
          throw new Error(`Stack Exchange API error (${errorData.error_name || errorData.error_id}): ${errorData.error_message || response.statusText}`);
        }
      }
      throw new Error(`Stack Exchange API request failed with status ${response.status}: ${response.statusText}`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('Unexpected response format from Stack Exchange API.');
    }

    if (!data || typeof data !== 'object') {
      throw new Error('Unexpected response format from Stack Exchange API.');
    }

    // Check for API-level errors
    if (data.error_id) {
      if (data.error_id === 502) {
        const cooldownSec = typeof data.backoff === 'number' && data.backoff > 0 ? data.backoff : 10;
        backoffUntilTimestamp = Date.now() + (cooldownSec * 1000);
      }
      throw new Error(`Stack Exchange API error (${data.error_name || data.error_id}): ${data.error_message || 'Unknown error'}`);
    }

    // Respect backoff requests from Stack Exchange API
    if (typeof data.backoff === 'number' && data.backoff > 0) {
      backoffUntilTimestamp = Date.now() + (data.backoff * 1000);
      console.warn(`[StackExchange API] Backoff requested: ${data.backoff} seconds.`);
    }

    // Track quota
    if (typeof data.quota_remaining === 'number') {
      lastQuotaRemaining = data.quota_remaining;
    }

    const items = Array.isArray(data.items) ? data.items : [];

    return {
      items,
      hasMore: Boolean(data.has_more),
      quotaRemaining: lastQuotaRemaining,
      totalCount: items.length
    };
  } catch (error) {
    if (timedOut) {
      throw new Error('Request timed out while contacting Stack Exchange API. Please try again.');
    }
    if (error && error.name === 'AbortError') {
      throw error;
    }
    if (error instanceof TypeError) {
      throw new Error('Network error: Unable to reach Stack Exchange API. Please check your internet connection.');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Returns the most recent quota remaining figure from Stack Exchange.
 * @returns {number|null}
 */
export function getStackExchangeQuota() {
  return lastQuotaRemaining;
}
