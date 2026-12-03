/**
 * DevTrail GitHub Service
 * Interacts with the GitHub REST API (v3) search endpoint.
 * Docs: https://docs.github.com/en/rest/search/search#search-repositories
 */

const GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_PER_PAGE = 18;
const REQUEST_TIMEOUT_MS = 15000;

/**
 * Searches for public GitHub repositories based on keyword, language, and sorting criteria.
 * 
 * @param {Object} params - Search options
 * @param {string} [params.query=''] - Search keywords
 * @param {string} [params.language=''] - Programming language filter (e.g. 'JavaScript', 'Python')
 * @param {string} [params.sort='stars'] - Sort criteria ('stars', 'updated', or '')
 * @param {string} [params.order='desc'] - Sort order ('desc' or 'asc')
 * @param {number} [params.page=1] - Page number (1-indexed)
 * @param {number} [params.perPage=DEFAULT_PER_PAGE] - Items per page
 * @param {AbortSignal} [params.signal] - Optional external abort signal
 * @returns {Promise<{items: Array, totalCount: number, rateLimitRemaining: number|null}>}
 */
export async function searchRepositories({
  query = '',
  language = '',
  sort = 'stars',
  order = 'desc',
  page = 1,
  perPage = DEFAULT_PER_PAGE,
  signal
} = {}) {
  const trimmedQuery = String(query ?? '').trim();
  const trimmedLang = String(language ?? '').trim();
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safePerPage = Math.min(100, Math.max(1, Number.parseInt(perPage, 10) || DEFAULT_PER_PAGE));

  // Construct GitHub Search Query 'q'
  const queryParts = [];
  if (trimmedQuery) {
    queryParts.push(trimmedQuery);
  }
  if (trimmedLang) {
    queryParts.push(`language:${trimmedLang}`);
  }

  // If no query and no language was provided, guide the search or search top repositories
  if (queryParts.length === 0) {
    queryParts.push('stars:>100');
  }

  const finalQuery = queryParts.join(' ');

  const searchParams = new URLSearchParams({
    q: finalQuery,
    order: order,
    page: String(safePage),
    per_page: String(safePerPage)
  });

  if (sort) {
    searchParams.set('sort', sort);
  }

  const url = `${GITHUB_API_BASE}/search/repositories?${searchParams.toString()}`;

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
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github.v3+json'
      },
      signal: controller.signal
    });

    const rateLimitRemainingHeader = response.headers.get('x-ratelimit-remaining');
    const rateLimitResetHeader = response.headers.get('x-ratelimit-reset');
    const retryAfterHeader = response.headers.get('retry-after');

    if (!response.ok) {
      const errorData = await response.json().catch(() => null);

      if (response.status === 403 || response.status === 429) {
        let resetTimeMessage = '';
        const resetTimestamp = rateLimitResetHeader ? Number.parseInt(rateLimitResetHeader, 10) : NaN;
        const retryAfterSeconds = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;

        if (Number.isFinite(resetTimestamp) && resetTimestamp > 0) {
          const resetDate = new Date(resetTimestamp * 1000);
          resetTimeMessage = ` Resets around ${resetDate.toLocaleTimeString()}.`;
        } else if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
          resetTimeMessage = ` Please wait ${retryAfterSeconds}s before retrying.`;
        }

        throw new Error(
          `GitHub API rate limit exceeded (10 requests/minute for unauthenticated search).${resetTimeMessage} Please wait a moment and try again.`
        );
      }

      if (response.status === 422) {
        throw new Error('Invalid search query. Please adjust your keywords or filters.');
      }

      const apiMessage = errorData && typeof errorData.message === 'string' ? ` (${errorData.message})` : '';
      throw new Error(`GitHub API request failed with status ${response.status}${apiMessage}`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('Unexpected response format from GitHub API.');
    }

    if (!data || typeof data !== 'object') {
      throw new Error('Unexpected response format from GitHub API.');
    }

    const parsedRemaining = rateLimitRemainingHeader !== null ? Number.parseInt(rateLimitRemainingHeader, 10) : NaN;

    return {
      totalCount: Number.isFinite(data.total_count) ? data.total_count : 0,
      incompleteResults: Boolean(data.incomplete_results),
      items: Array.isArray(data.items) ? data.items : [],
      rateLimitRemaining: Number.isFinite(parsedRemaining) ? parsedRemaining : null
    };
  } catch (error) {
    if (timedOut) {
      throw new Error('Request timed out while contacting GitHub. Please check your connection and try again.');
    }
    if (error && error.name === 'AbortError') {
      throw error;
    }
    if (error instanceof TypeError) {
      throw new Error('Network error: Unable to reach GitHub. Please check your internet connection.');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
