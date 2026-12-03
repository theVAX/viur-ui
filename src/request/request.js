import { ref, computed, watch } from "vue"
import { createFetch } from "@vueuse/core"
import { getCached, setCached, invalidateByKey, clearCache } from "./cache.js"
import { normalizeStructure } from "./skel.js"
import { normalizeEnvelope } from "./envelope.js"
import { notify, requestMessage } from "./messageStore.js"
import { HTTPError } from "./errors.js"
import { AccountMismatchError, isAccountMismatch, reportAccountMismatch, setAccountHeader } from "./account.js"

export { HTTPError }

/** Merge header sources (plain objects, `Headers`, or nothing) into one `Headers`; later sources win. */
function mergeHeaders(...sources) {
  const merged = new Headers()
  for (const source of sources) {
    const entries = source instanceof Headers ? source.entries() : Object.entries(source ?? {})
    for (const [name, value] of entries) merged.set(name, value)
  }
  return merged
}

const controllerPath = (controller) => (Array.isArray(controller) ? controller.join(".") : controller)

/**
 * Query params as ViUR reads them: an array becomes a repeated param (`key=a&key=b`),
 * which the server turns back into a list. `new URLSearchParams(obj)` would join it to `a,b`.
 * Anything but a plain object (string, `URLSearchParams`, `FormData`, pairs) passes through
 * `URLSearchParams` unchanged.
 */
function toSearchParams(params) {
  if (!params) return new URLSearchParams()
  if (!isPlainObject(params)) return new URLSearchParams(params)
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    Array.isArray(v) ? v.forEach((item) => qs.append(k, item)) : qs.append(k, v)
  }
  return qs
}

function isPlainObject(value) {
  const proto = typeof value === "object" && value !== null && Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * List params as a plain object, the form filter()/reset()/next() spread and edit.
 * A query string or `URLSearchParams` is read once (a repeated key becomes an array);
 * an object spread would split a string into characters and drop URLSearchParams entries.
 */
function toParamsObject(params) {
  if (!params || isPlainObject(params)) return { ...params }
  const qs = new URLSearchParams(params)
  const out = {}
  for (const key of new Set(qs.keys())) {
    const values = qs.getAll(key)
    out[key] = values.length > 1 ? values : values[0]
  }
  return out
}

/**
 * Build a ViUR request URL: `[/lang]/<renderer>[/<version>]/<controller>/<endpoint>`.
 *
 * `version` is optional and orthogonal to `renderer`. Omit it to hit the
 * unversioned endpoint (e.g. `/json/…`), which the server aliases to the newest
 * wire format (envelope v2). Pass `2`/`"v2"` or `1`/`"v1"` to pin a version
 * (`/json/v2/…`, `/json/v1/…`). A numeric version is rendered as `v<n>`.
 */
function create_url({ controller, endpoint, renderer = "json", version = null, lang = null } = {}) {
  if (!controller) {
    throw new Error("Parameter 'controller' is required")
  }
  if (!endpoint) {
    throw new Error("Parameter 'endpoint' is required")
  }

  let url = ""

  if (lang) url += `/${lang}`

  url += `/${renderer}`

  const versionSegment = version == null ? null : typeof version === "number" ? `v${version}` : version
  if (versionSegment) url += `/${versionSegment}`

  if (Array.isArray(controller)) {
    url += "/" + controller.join("/")
  } else {
    url += `/${controller}`
  }

  url += `/${endpoint}`

  if (url && !(url.startsWith("http://") || url.startsWith("https://") || url.startsWith("//"))) {
    url = (import.meta.env.VITE_API_URL ? import.meta.env.VITE_API_URL : window.location.origin) + url
  }

  return url
}

const SKEY_BATCH_SIZE = 10
let _skeyCache = []
let _skeyPending = null

async function _refillSkeys(renderer) {
  const base = import.meta.env.VITE_API_URL ?? window.location.origin
  try {
    let response = await fetch(`${base}/${renderer}/skey?amount=${SKEY_BATCH_SIZE}`, { credentials: "include" })
    if (!response.ok) {
      response = await fetch(`${base}/${renderer}/skey`, { credentials: "include" })
      if (!response.ok) throw new Error("Failed to fetch skey token")
    }
    let data = await response.json()
    if (!Array.isArray(data)) data = [data]
    _skeyCache.push(...data)
  } finally {
    // also on failure: otherwise every later caller awaits the same rejected promise
    _skeyPending = null
  }
}

async function fetchSkeyToken(renderer) {
  try {
    if (_skeyCache.length === 0) {
      if (!_skeyPending) _skeyPending = _refillSkeys(renderer)
      await _skeyPending
    }
    return _skeyCache.shift()
  } catch (error) {
    throw error
  }
}

/** A failed cache lookup is a miss: thrown in beforeFetch it would skip VueUse's catch/finally
 *  and leave the request loading for good. */
function cacheLookupFailed(error) {
  console.warn("[request] cache lookup failed", error)
  return null
}

async function executeAndThrow(fetchResult, executeImpl) {
  try {
    await executeImpl()
    if (fetchResult.error.value) {
      throw fetchResult.error.value
    }
    return fetchResult
  } catch (error) {
    throw error
  }
}

/** fetch() for the list: a cache hit from beforeFetch is answered as a response, without network. */
function _fetchOrHit(url, { cacheHit, ...init } = {}) {
  if (!cacheHit) return globalThis.fetch(url, init)
  return Promise.resolve(new Response(JSON.stringify(cacheHit), { headers: { "Content-Type": "application/json" } }))
}

function createControllerListFetch({ all = false, secure = false } = {}) {
  return (
    controller,
    {
      params: initialParams = {},
      group = null,
      url = null,
      renderer = import.meta.env.VITE_DEFAULT_RENDERER ?? "json",
      version = null,
      immediate = true,
      cached = false,
      ttl = 0,
      // push failures to the message store (when one exists)
      messages = true,
      // extra request headers for the LIST requests (not the structure fetch):
      // object or function returning one — e.g. X-VIUR-BONELIST, evaluated per
      // request so the caller can react to state changes.
      headers = null,
      // page size sent as `limit` (the server default is 30); a `limit` in params or
      // in `url` wins. null sends none. Loading everything defaults to 99 (the server's
      // external limit is configurable, default 100). Only positive integers: viur-core
      // reads limit=0 as "no limit".
      limit = all ? 99 : null,
      // false: do not fetch /structure at all, `structure` stays {}
      structure: withStructure = true,
    } = {}
  ) => {
    if (limit !== null && !(Number.isInteger(limit) && limit > 0)) {
      throw new TypeError(`limit must be a positive integer or null, got ${String(limit)}`)
    }
    const data = ref([]) // skellist
    const structure = ref({})
    const cursor = ref("")
    const orders = ref([])
    // Ours, not VueUse's: VueUse stores what onFetchError returns after an await and
    // without checking its run, so a superseded run would overwrite a newer error.
    const error = ref(null)
    const params = ref(toParamsObject(initialParams))
    let _isNext = false
    // Bumped by execute()/reset(). A request remembers the generation it started
    // in; once a newer one exists it must not write anymore. Aborting alone is
    // not enough: after the list response arrived, afterFetch still awaits the
    // structure round trip and would then write into the already cleared state.
    let _generation = 0

    function _buildUrl() {
      const full = url ?? create_url({ controller, endpoint: group ? `list/${group}` : "list", renderer, version })
      const fromParams = toSearchParams(params.value)
      // a custom url may carry a query and a fragment of its own: its segments stay
      // byte for byte (signed urls, IndexedDB key), only overridden ones are dropped
      const hashAt = full.indexOf("#")
      const hash = hashAt < 0 ? "" : full.slice(hashAt)
      const [base, ...queryRest] = (hashAt < 0 ? full : full.slice(0, hashAt)).split("?")
      const query = queryRest.join("?")
      let segments = query ? query.split("&") : []
      // single-valued: params replace the url's value, precedence params > url > option
      for (const k of ["cursor", "limit"]) {
        if (!fromParams.has(k)) continue
        segments = segments.filter((seg) => !new URLSearchParams(seg).has(k))
        fromParams.set(k, fromParams.get(k))
      }
      // added here, not stored in params, so filter()/reset() keep it
      if (limit !== null && !fromParams.has("limit") && !segments.some((seg) => new URLSearchParams(seg).has("limit")))
        fromParams.append("limit", limit)
      if (!fromParams.toString()) return full
      return `${base}?${[...segments, fromParams.toString()].join("&")}${hash}`
    }

    /**
     * Fetch the structure of the list.
     *
     * Two response shapes are in circulation:
     *   • current:  `/<modul>/structure` renders like any other action, i.e.
     *     `{ action: "structure.view", values, structure }`
     *   • historic (getStructure): `{ viewSkel: {…}, editSkel: {…} }`
     * Additionally, the structure can be a PAIR LIST
     * (`json.bone.structure.keytuples`) — normalizeStructure flattens that.
     */
    async function _fetchStructure(generation) {
      const skeltype =
        params.value.skelType === "node"
          ? "viewNodeSkel"
          : params.value.skelType === "leaf"
            ? "viewLeafSkel"
            : "viewSkel"
      let url = create_url({ controller, endpoint: "structure", renderer, version })
      if (params.value.skelType) {
        url += `${url.includes("?") ? "&" : "?"}skelType=${encodeURIComponent(params.value.skelType)}`
      }
      try {
        const resp = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } })
        if (!resp.ok) return
        const body = normalizeEnvelope(await resp.json())
        const raw = body?.["structure"] ?? body?.[skeltype]
        if (raw && generation === _generation) structure.value = normalizeStructure(raw)
      } catch {
        // the structure is optional, the list stays usable without it
      }
    }

    /** Write one response as a snapshot: a sync watcher may restart the list on any
     *  of these writes, everything after that belongs to the old run. */
    function _publish(generation, values) {
      for (const [target, value] of values) {
        if (generation !== _generation) return false
        target.value = value
      }
      return generation === _generation
    }

    const listUrl = ref(_buildUrl())

    const useViurFetch = createFetch({
      baseUrl: "",
      fetchOptions: {
        credentials: "include",
        headers: { Accept: "application/json" },
      },
      options: {
        async beforeFetch({ options, url }) {
          // taken before the first await: the run belongs to the state it started in
          const generation = _generation
          const isNext = _isNext
          error.value = null
          const extraHeaders = typeof headers === "function" ? headers() : headers
          if (extraHeaders) options.headers = { ...options.headers, ...extraHeaders }
          if (cached && !isNext) {
            const hit = await getCached(url, ttl).catch(cacheLookupFailed)
            // answered by _fetchOrHit, so a hit runs through afterFetch, its generation
            // checks and VueUse's finally like a response; cancel() would end the
            // loading state of a newer run unconditionally
            if (hit) return { options: { ...options, cacheHit: hit }, url, generation, isNext, hit: true }
          }
          if (!secure) return { options, url, generation, isNext }
          try {
            const skey = await fetchSkeyToken(renderer)
            const separator = url.includes("?") ? "&" : "?"
            return { url: `${url}${separator}skey=${skey}`, options, generation, isNext }
          } catch (error) {
            throw error
          }
        },
        async afterFetch(ctx) {
          // Normalize v1/v2 up to the canonical v2 envelope, then read the list
          // payload from `data` and pagination from `meta`.
          const { generation, isNext, hit } = ctx.context
          if (generation !== _generation) return ctx
          const responseData = normalizeEnvelope(ctx.data)
          // a hit has its inline structure or none, it costs no /structure request
          if (!isNext && withStructure && !hit) {
            try {
              await _fetchStructure(generation)
            } catch (error) {
              throw error
            }
            if (generation !== _generation) return ctx
          }
          // a hit may be a bare array (a GET of createControllerFetch, a server without
          // envelope); the cache path always served it as the list
          const list = responseData.data ?? (hit && Array.isArray(responseData) ? responseData : [])
          const values = [
            [cursor, responseData.meta?.cursor ?? ""],
            [orders, responseData.meta?.orders ?? []],
            [data, isNext ? data.value.concat(list) : list],
          ]
          // Some installations deliver the structure along with the list
          // (compatibility flag `json.bone.structure.inlists`) — then the
          // separate call above was in vain, but this one is more current.
          if (withStructure && responseData.structure) {
            values.unshift([structure, normalizeStructure(responseData.structure)])
          }
          if (!_publish(generation, values)) return ctx
          if (cached && !isNext && !hit) {
            const entityKeys = list.map((s) => s.key).filter(Boolean)
            await setCached(ctx.url ?? listUrl.value, responseData, entityKeys).catch((error) => {
              throw error
            })
          }
          ctx.data = data.value
          return ctx
        },
        onFetchError(ctx) {
          // A superseded or aborted request is no failure: `error` stays with the
          // current run.
          if (ctx.context.generation !== _generation || ctx.error?.name === "AbortError") return ctx
          ctx.error = new HTTPError(ctx.response?.status, ctx.response?.statusText, ctx.error?.message, ctx.response)
          error.value = ctx.error
          if (messages) {
            notify(
              requestMessage({ method: "GET", endpoint: "list", module: controllerPath(controller), error: ctx.error })
            )
          }
          return ctx
        },
      },
    })

    // all=true starts through our own execute() below, which loads every page
    const fetchOptions = { immediate: immediate && !all, fetch: _fetchOrHit }
    const { isFetching, isFinished, execute: _execute, abort } = useViurFetch(listUrl, fetchOptions).json()

    /** Everything loaded: last response is in and no cursor left open. From here
     *  on, sorting/filtering may run locally on the dataset. */
    const complete = computed(() => isFinished.value && !cursor.value)

    const fetchResult = {
      data,
      structure,
      orders,
      cursor,
      params,
      complete,
      isFetching,
      isFinished,
      error,
      execute,
      next,
      nextAll,
      filter,
      reset,
    }

    if (all && immediate) {
      execute().catch(() => {
        // already in `error`; rethrowing here would only be an unhandled rejection
      })
    }

    /** First page; with all=true it only resolves once every page is in. */
    async function execute() {
      _generation++
      const generation = _generation
      _isNext = false
      abort()
      data.value = []
      structure.value = {}
      cursor.value = ""
      orders.value = []
      const { cursor: _, ...rest } = params.value
      params.value = rest
      listUrl.value = _buildUrl()
      try {
        const result = await executeAndThrow(fetchResult, _execute)
        // a newer execute()/reset() took over meanwhile — that one loads the rest
        if (all && generation === _generation) await nextAll()
        return result
      } catch (error) {
        throw error
      }
    }

    // Page loads queue up: two at once would send the same cursor, and the
    // second request would abort the first.
    let _advancing = Promise.resolve()

    /** Load one more page for the run `generation`; detects the ViUR end (empty
     *  page with the same cursor marker) and then clears the cursor. Returns true
     *  on progress, false at the end or once execute()/filter()/reset() restarted
     *  the list. */
    function _advance(generation) {
      try {
        const run = _advancing.then(() => _advanceOnce(generation))
        // the queue goes on after a failed page; the caller still gets the error
        _advancing = run.catch(() => {})
        return run
      } catch (error) {
        throw error
      }
    }

    async function _advanceOnce(generation) {
      try {
        if (generation !== _generation || !cursor.value) return false
        const before = data.value.length
        const cursorBefore = cursor.value
        params.value = { ...params.value, cursor: cursor.value }
        _isNext = true
        listUrl.value = _buildUrl()
        await executeAndThrow(fetchResult, _execute)
        // the state belongs to the newer run now, its end is not ours to declare
        if (generation !== _generation) return false
        if (data.value.length === before && cursor.value === cursorBefore) {
          cursor.value = ""
          return false
        }
        return true
      } catch (error) {
        throw error
      }
    }

    /** Load the next `pages` pages (default: one) — e.g. directly as the
     *  handler of the DataTable cursor bar: `@load-more="({ pages }) =>
     *  pages === 'all' ? list.nextAll() : list.next(pages)"`. */
    async function next(pages = 1) {
      const generation = _generation
      try {
        let remaining = pages
        while (remaining-- > 0) {
          if (!(await _advance(generation))) return
        }
      } catch (error) {
        throw error
      }
    }

    /** Load all remaining pages ("load everything"). */
    async function nextAll() {
      const generation = _generation
      try {
        while (await _advance(generation)) {
          /* until the end */
        }
      } catch (error) {
        throw error
      }
    }

    function filter(newParams) {
      params.value = toParamsObject(newParams)
      return execute()
    }

    function reset() {
      _generation++
      abort()
      data.value = []
      structure.value = {}
      cursor.value = ""
      orders.value = []
      const { cursor: _, ...rest } = params.value
      params.value = rest
    }

    return fetchResult
  }
}

/**
 * Convenience fetch for Tree prototypes: loads nodes and leaves of one parent
 * node together. Internally composes two list fetches (`skelType=node` and
 * `skelType=leaf`) that share the same params, so `filter()`/`execute()`/
 * `reset()` apply to both.
 *
 * - `nodes` / `leaves`: the individual skellists
 * - `data`: nodes followed by leaves, each item enriched with `skelType`
 * - `structure`: `{ node, leaf }` structures
 * - `next()`: paginates nodes first, then leaves; `hasMore` tells if there is more
 * - `open(parententry)`: shortcut for `filter({ ...params, parententry })`
 *
 * @param {string|string[]} controller
 * @param {object} [options] same as `useListFetch` (minus `group`/`url`), plus
 *   `parententry` (shortcut for `params.parententry`) and `all` (fetch every
 *   page of both lists automatically)
 */
export function useTreeFetch(
  controller,
  { params: initialParams = {}, parententry = null, all = false, ...listOptions } = {}
) {
  const baseParams = toParamsObject(initialParams)
  if (parententry) baseParams.parententry = parententry

  const listFetch = all ? useListFetchAll : useListFetch
  const nodes = listFetch(controller, { ...listOptions, params: { ...baseParams, skelType: "node" } })
  const leaves = listFetch(controller, { ...listOptions, params: { ...baseParams, skelType: "leaf" } })

  // Bumped by execute()/filter()/reset(): paging that started before must not
  // go on with the leaves of the restarted tree.
  let _generation = 0

  const data = computed(() => [
    ...nodes.data.value.map((skel) => ({ ...skel, skelType: "node" })),
    ...leaves.data.value.map((skel) => ({ ...skel, skelType: "leaf" })),
  ])
  const structure = computed(() => ({ node: nodes.structure.value, leaf: leaves.structure.value }))
  const isFetching = computed(() => nodes.isFetching.value || leaves.isFetching.value)
  const isFinished = computed(() => nodes.isFinished.value && leaves.isFinished.value)
  const error = computed(() => nodes.error.value ?? leaves.error.value)
  const hasMore = computed(() => !!(nodes.cursor.value || leaves.cursor.value))
  /** Both lists fully loaded — sorting/filtering may run locally. */
  const complete = computed(() => isFinished.value && !hasMore.value)

  function _both(fn) {
    return Promise.all([fn(nodes), fn(leaves)])
  }

  function execute() {
    _generation++
    return _both((l) => l.execute())
  }

  // Load one more page: nodes to the end first, then leaves. useListFetch.next()
  // detects the ViUR end (empty page with the same cursor marker) itself and
  // then clears its cursor — only progress counts here.
  async function _nextOf(list) {
    try {
      const before = list.data.value.length
      await list.next()
      return list.data.value.length > before
    } catch (error) {
      throw error
    }
  }

  async function next() {
    const generation = _generation
    try {
      if (nodes.cursor.value && (await _nextOf(nodes))) return
      if (generation === _generation && leaves.cursor.value) await _nextOf(leaves)
    } catch (error) {
      throw error
    }
  }

  /** Load all remaining pages of both lists ("load everything"). */
  async function nextAll() {
    const generation = _generation
    try {
      // each list stops by itself when it restarts, and counts a new cursor as progress
      await nodes.nextAll()
      if (generation === _generation) await leaves.nextAll()
    } catch (error) {
      throw error
    }
  }

  function filter(newParams) {
    _generation++
    const { skelType: _, ...rest } = toParamsObject(newParams)
    return _both((l) => l.filter({ ...rest, skelType: l === nodes ? "node" : "leaf" }))
  }

  function open(key) {
    const { skelType: _, cursor: __, ...rest } = nodes.params.value
    return filter({ ...rest, parententry: key })
  }

  function reset() {
    _generation++
    nodes.reset()
    leaves.reset()
  }

  return {
    nodes,
    leaves,
    data,
    structure,
    isFetching,
    isFinished,
    error,
    hasMore,
    complete,
    execute,
    next,
    nextAll,
    filter,
    open,
    reset,
  }
}

export function createControllerFetch({
  endpoint,
  method = "GET",
  secure = false,
  invalidates = false,
  invalidatesAll = false,
} = {}) {
  return (controller, args = "/", data = {}, ctx = {}) => {
    const renderer = ctx.renderer ?? import.meta.env.VITE_DEFAULT_RENDERER ?? "json"
    const {
      version = null,
      lang = null,
      headers = {},
      mode = null,
      skey: ctxSkey = null,
      cached = false,
      ttl = 0,
      immediate = true,
      // extra URL query string/params, appended to the request URL for GET and
      // POST alike (e.g. query carried on a server-provided `follow` URL)
      query = null,
      // feed the message store (when one exists): success/rejected on POST,
      // errors on every method. `false` keeps this request silent.
      messages = true,
    } = ctx

    // Stable cache key: base URL + data params, skey excluded so it stays consistent across requests
    let _cacheKey = null
    let _cachedHit = null

    const fetchReturn = createFetch({
      baseUrl: "",
      fetchOptions: {
        credentials: "include",
        headers: { Accept: "application/json" },
      },
      options: {
        async beforeFetch({ options, url, cancel }) {
          // useFetch keeps the response of an earlier execute(): a network error of this call must not be
          // classified (or reported) by the status of that old one
          fetchReturn.response.value = null
          let skeyToken = null
          try {
            skeyToken = secure ? ctxSkey || (await fetchSkeyToken(renderer)) : null
          } catch (error) {
            throw error
          }
          const base = create_url({ controller, endpoint, renderer, version, lang })
          const extraQs = query ? toSearchParams(query).toString() : ""

          options.method = method
          const requestHeaders = mergeHeaders(options.headers, headers)
          setAccountHeader(requestHeaders, method)
          options.headers = Object.fromEntries(requestHeaders.entries())
          if (mode) options.mode = mode

          if (method.toUpperCase() === "GET") {
            const dataQs = toSearchParams(data).toString()
            const qs = [dataQs, extraQs].filter(Boolean).join("&")
            _cacheKey = qs ? `${base}?${qs}` : base

            if (cached) {
              const hit = await getCached(_cacheKey, ttl).catch(cacheLookupFailed)
              if (hit) {
                _cachedHit = hit
                cancel()
                return { url, options }
              }
            }

            const finalUrl = skeyToken
              ? `${_cacheKey}${_cacheKey.includes("?") ? "&" : "?"}skey=${skeyToken}`
              : _cacheKey
            return { url: finalUrl, options }
          }

          const formData =
            data instanceof FormData
              ? data
              : (() => {
                  const fd = new FormData()
                  for (const [key, value] of Object.entries(data)) {
                    if (Array.isArray(value)) {
                      value.forEach((item) => {
                        if (item !== null && item !== undefined) fd.append(key, item)
                      })
                    } else if (value !== null && value !== undefined) {
                      fd.append(key, value)
                    }
                  }
                  return fd
                })()
          if (skeyToken) formData.append("skey", skeyToken)
          options.body = formData
          const postUrl = extraQs ? `${base}${base.includes("?") ? "&" : "?"}${extraQs}` : base
          return { url: postUrl, options }
        },
        onFetchError(ctx) {
          if (isAccountMismatch(ctx.response)) {
            reportAccountMismatch("refused", ctx.response)
            ctx.error = new AccountMismatchError(
              ctx.response.status,
              ctx.response.statusText,
              ctx.error?.message,
              ctx.response
            )
          } else {
            ctx.error = new HTTPError(ctx.response?.status, ctx.response?.statusText, ctx.error?.message, ctx.response)
          }
          if (messages) {
            notify(requestMessage({ method, endpoint, module: controllerPath(controller), error: ctx.error }))
          }
          return ctx
        },
        async afterFetch(ctx) {
          // Normalize v1/v2 up to the canonical v2 envelope so downstream
          // consumers (and cache/invalidation below) read the entity from `data`.
          ctx.data = normalizeEnvelope(ctx.data)
          if (messages) {
            const message = requestMessage({ method, endpoint, module: controllerPath(controller), body: ctx.data })
            if (message) notify(message)
          }
          // The server already answered: a failing cache must not turn that into an error
          const cacheFailed = (error) => console.warn("[request] cache update failed", error)
          if (cached && method.toUpperCase() === "GET" && _cacheKey) {
            const entityKey = ctx.data?.data?.key
            await setCached(_cacheKey, ctx.data, entityKey ? [entityKey] : []).catch(cacheFailed)
          }
          if (invalidates) {
            const keys = []
            if (data.key) keys.push(data.key)
            if (ctx.data?.data?.key) keys.push(ctx.data.data.key)
            if (keys.length) await invalidateByKey(keys).catch(cacheFailed)
          }
          if (invalidatesAll) {
            // every cached request of the module, in any language and version (see create_url)
            const base = import.meta.env.VITE_API_URL ? import.meta.env.VITE_API_URL : window.location.origin
            const modulePath = Array.isArray(controller) ? controller.join("/") : controller
            const inModule = new RegExp(`^(/[^/]+)?/${renderer}(/v\\d+)?/${modulePath}/`)
            await clearCache(
              (cacheKey) => cacheKey.startsWith(base) && inModule.test(cacheKey.slice(base.length))
            ).catch(cacheFailed)
          }
          return ctx
        },
      },
    })(args, { immediate }).json()

    const _execute = fetchReturn.execute
    fetchReturn.execute = () => executeAndThrow(fetchReturn, _execute)

    // When a cache hit cancelled the fetch, isFinished fires but data is null.
    // Apply the cached value once isFinished becomes true.
    const stop = watch(fetchReturn.isFinished, (finished) => {
      if (finished && _cachedHit !== null) {
        fetchReturn.data.value = _cachedHit
        _cachedHit = null
        stop()
      }
    })

    return fetchReturn
  }
}

/**
 * Upload a file to ViUR.
 * 1. POST /file/getUploadURL  (secure) — get signed upload URL + uploadKey
 * 2. POST uploadUrl           (no-cors) — push raw file bytes to storage
 * 3. POST /file/add           (secure) — register the file in ViUR
 *
 * @param {File} file
 * @param {{ target?: string, publicUpload?: boolean, renderer?: string }} [options]
 * @returns {Promise<object>} values of the newly created file skel
 */
function _toFormData(obj) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) {
      value.forEach((item) => fd.append(key, item))
    } else if (value !== undefined && value !== null) {
      fd.append(key, value)
    }
  }
  return fd
}

export async function uploadFile(
  file,
  { target = undefined, publicUpload = false, renderer = null, version = null, signal = undefined } = {}
) {
  try {
    const _renderer = renderer ?? import.meta.env.VITE_DEFAULT_RENDERER ?? "json"
    const fetchOpts = { credentials: "include", method: "POST", signal }
    const postHeaders = () => {
      const headers = new Headers({ Accept: "application/json" })
      setAccountHeader(headers, "POST")
      return headers
    }
    /** A refusal for the account marker must reach the app, not vanish into a generic error. */
    const failed = (response, message) => {
      if (!isAccountMismatch(response)) return new Error(message)
      reportAccountMismatch("refused", response)
      return new AccountMismatchError(response.status, response.statusText, message, response)
    }

    // Step 1: get upload URL
    const filedata = {
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size.toString(),
    }
    if (target) filedata.node = target
    if (publicUpload) filedata.public = true
    const fd1 = _toFormData(filedata)
    fd1.append("skey", await fetchSkeyToken(_renderer))

    const getUrlResp = await fetch(
      create_url({ controller: "file", endpoint: "getUploadURL", renderer: _renderer, version }),
      {
        ...fetchOpts,
        headers: postHeaders(),
        body: fd1,
      }
    )
    if (!getUrlResp.ok) throw failed(getUrlResp, `getUploadURL failed: ${getUrlResp.status}`)
    // Envelope-agnostic: v2 carries the payload in `data`, v1 in `values`.
    const getUrlData = normalizeEnvelope(await getUrlResp.json())
    const { uploadUrl, uploadKey } = getUrlData.data ?? getUrlData.values ?? {}

    // Step 2: upload raw bytes to external storage (no-cors, no credentials)
    await fetch(uploadUrl, { method: "POST", body: file, mode: "no-cors", signal })

    // Step 3: register file in ViUR
    const fd3 = _toFormData({ key: uploadKey, skelType: "leaf" })
    fd3.append("skey", await fetchSkeyToken(_renderer))

    const addResp = await fetch(create_url({ controller: "file", endpoint: "add", renderer: _renderer, version }), {
      ...fetchOpts,
      headers: postHeaders(),
      body: fd3,
    })
    if (!addResp.ok) throw failed(addResp, `file/add failed: ${addResp.status}`)
    const addData = normalizeEnvelope(await addResp.json())
    if (addData.status !== "success") throw new Error(`Upload failed: ${JSON.stringify(addData)}`)
    return addData.data ?? addData.values
  } catch (error) {
    throw error
  }
}

function _absolute(url) {
  if (
    url &&
    !(url.startsWith("http://") || url.startsWith("https://") || url.startsWith("//") || url.startsWith("data:"))
  ) {
    return (import.meta.env.VITE_API_URL ?? window.location.origin) + url
  }
  return url
}

/**
 * Build a download URL for a file bone value.
 * @param {any} bone - file bone value (object with dest, or raw URL string)
 * @param {boolean} [thumbnail=false] - use thumbnail URL if available
 * @param {string} [renderer]
 * @returns {string|null}
 */
export function downloadUrlFor(bone, thumbnail = false, renderer = import.meta.env.VITE_DEFAULT_RENDERER ?? "json") {
  if (bone && typeof bone === "object" && "dest" in bone) {
    let url
    if (thumbnail && "thumbnail" in bone["dest"]) {
      url = bone["dest"]["thumbnail"]
    } else if ("downloadUrl" in bone["dest"]) {
      url = bone["dest"]["downloadUrl"]
    } else {
      return null
    }
    return url.startsWith("data:") ? url : _absolute(`/${renderer}${url}`)
  }
  return _absolute(bone)
}

/**
 * Build a serving URL for a Google Cloud Storage file.
 * Converts https://<host>.googleusercontent.com/<key> → /file/serve/<host>/<key>[/<size>][/<filename>][?options&download]
 * @param {string} servingurl
 * @param {number|null} [size]
 * @param {string|null} [filename]
 * @param {string} [options=""]
 * @param {boolean} [download=false]
 * @returns {string}
 */
export function serveUrlFor(servingurl, size = null, filename = null, options = "", download = false) {
  const match = servingurl?.match(/^https:\/\/(.*?)\.googleusercontent\.com\/(.*?)$/)
  if (!match) return _absolute(servingurl)

  let url = `/file/serve/${match[1]}/${match[2]}`
  if (size) url += `/${size}`
  if (filename) url += `/${filename}`

  const qs = Object.entries({ options, download })
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`)
  if (qs.length) url += `?${qs.join("&")}`

  return _absolute(url)
}

export function resetState() {
  _skeyCache = []
  _skeyPending = null
  return clearCache()
}

export const useStructureFetch = createControllerFetch({ endpoint: "structure" })
export const useListFetch = createControllerListFetch()
export const useListFetchAll = createControllerListFetch({ all: true })
export const useViewFetch = createControllerFetch({ endpoint: "view" })
export const useEditFetch = createControllerFetch({ endpoint: "edit", method: "POST", secure: true, invalidates: true })
export const useDeleteFetch = createControllerFetch({
  endpoint: "delete",
  method: "POST",
  secure: true,
  invalidates: true,
})
export const useAddFetch = createControllerFetch({
  endpoint: "add",
  method: "POST",
  secure: true,
  invalidatesAll: true,
})

/**
 * Clone an entry. Works for both prototypes:
 * - List: `useCloneFetch("items", "/", { key, ...values })`
 * - Tree: `useCloneFetch("files", "/", { skelType: "node", key, parententry, ...values })`
 * Pass `bounce: true` to validate without writing (returns the clone form).
 */
export const useCloneFetch = createControllerFetch({
  endpoint: "clone",
  method: "POST",
  secure: true,
  invalidatesAll: true,
})

/**
 * Preview an entry without writing it (List prototype only).
 * `usePreviewFetch("items", "/", { ...values })`
 */
export const usePreviewFetch = createControllerFetch({ endpoint: "preview", method: "POST", secure: true })

/**
 * Move a node or leaf to another node (Tree prototype only).
 * `useMoveFetch("files", "/", { skelType: "leaf", key, parentNode, sortindex })`
 * Invalidates the moved entity and all cached lists of the controller, since
 * both the source and destination node listings change.
 */
export const useMoveFetch = createControllerFetch({
  endpoint: "move",
  method: "POST",
  secure: true,
  invalidates: true,
  invalidatesAll: true,
})

/**
 * List the root nodes (repositories) available to the current user (Tree
 * prototype only). The response is a plain array of `{ name, key }`.
 * `useListRootNodesFetch("files")`
 */
export const useListRootNodesFetch = createControllerFetch({ endpoint: "listRootNodes" })
