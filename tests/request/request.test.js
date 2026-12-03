import { describe, it, expect, beforeEach, vi } from "vitest"
import { watch } from "vue"
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb"
import {
  useListFetch,
  useListFetchAll,
  useTreeFetch,
  useViewFetch,
  useEditFetch,
  useAddFetch,
  useDeleteFetch,
  useCloneFetch,
  usePreviewFetch,
  useMoveFetch,
  useListRootNodesFetch,
  useStructureFetch,
  createControllerFetch,
  uploadFile,
  resetState,
  HTTPError,
} from "../../src/request/request.js"
import { setCached, clearCache } from "../../src/request/cache.js"

// ─── Helpers ──────────────────────────────────────────────────────────────────

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: { get: (k) => (k === "content-type" ? "application/json" : null) },
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
    clone() {
      return this
    },
  }
}

async function waitUntilFinished(result, timeout = 3000) {
  await vi.waitFor(
    () => {
      if (!result.isFinished.value) throw new Error("not finished yet")
    },
    { timeout }
  )
}

const BASE = "http://api.test"

// ─── Reset state before each test ─────────────────────────────────────────────

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  globalThis.IDBKeyRange = IDBKeyRange
  await resetState()
  vi.restoreAllMocks()
})

// ─── HTTPError ─────────────────────────────────────────────────────────────────

describe("HTTPError", () => {
  it("is an Error with statusCode, statusText, response", () => {
    const resp = { ok: false, status: 404 }
    const err = new HTTPError(404, "Not Found", "not there", resp)
    expect(err).toBeInstanceOf(Error)
    expect(err.statusCode).toBe(404)
    expect(err.statusText).toBe("Not Found")
    expect(err.message).toBe("not there")
    expect(err.response).toBe(resp)
  })

  it("uses statusText as message when message is omitted", () => {
    const err = new HTTPError(500, "Internal Server Error")
    expect(err.message).toBe("Internal Server Error")
  })
})

// ─── skey batching ────────────────────────────────────────────────────────────

describe("skey token fetching", () => {
  it("fetches a batch and reuses tokens", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3"])
      return jsonResponse({ action: "editSuccess", values: { key: "k1" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const r1 = useEditFetch("mod", "/", { key: "k1" })
    const r2 = useEditFetch("mod", "/", { key: "k2" })
    await waitUntilFinished(r1)
    await waitUntilFinished(r2)

    const skeyCalls = fetchMock.mock.calls.filter(([url]) => url.includes("/skey"))
    // Both requests share the same batch — only one skey fetch needed
    expect(skeyCalls.length).toBe(1)
  })

  it("falls back to single skey when batch endpoint returns non-ok", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey?amount=")) return jsonResponse(null, 400)
      if (url.includes("/skey")) return jsonResponse("single-sk")
      return jsonResponse({ action: "editSuccess", values: {} })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useEditFetch("mod", "/", {})
    await waitUntilFinished(result)

    const fallbackCall = fetchMock.mock.calls.find(([url]) => url.includes("/skey") && !url.includes("amount="))
    expect(fallbackCall).toBeDefined()
  })

  it("fetches skeys again after a failed refill", async () => {
    let skeyAvailable = false
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return skeyAvailable ? jsonResponse(["sk1"]) : jsonResponse(null, 500)
        return jsonResponse({ action: "editSuccess", values: {} })
      })
    )

    await expect(useEditFetch("mod", "/", {}, { immediate: false }).execute()).rejects.toThrow()

    skeyAvailable = true
    const second = useEditFetch("mod", "/", {}, { immediate: false })
    await second.execute()
    expect(second.error.value).toBeNull()
  })
})

// ─── useListFetch ─────────────────────────────────────────────────────────────

describe("useListFetch", () => {
  function makeFetch({ skellist = [], cursor = "", orders = [], viewSkel = {} } = {}) {
    return vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel })
      return jsonResponse({ skellist, cursor, orders })
    })
  }

  it("GETs /json/{controller}/list", async () => {
    const fetchMock = makeFetch({ skellist: [{ key: "e1" }] })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    const listCall = fetchMock.mock.calls.find(([url]) => url.includes("/list"))
    expect(listCall[0]).toContain(`${BASE}/json/items/list`)
    expect(result.data.value).toEqual([{ key: "e1" }])
  })

  it("passes params as query string", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, params: { search: "hello", limit: 10 } })
    await result.execute()
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/list"))
    expect(url).toContain("search=hello")
    expect(url).toContain("limit=10")
  })

  it("sends no limit by default", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false })
    await result.execute()

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/list"))
    expect(url).not.toContain("limit=")
  })

  it("structure: false fetches no structure", async () => {
    const fetchMock = makeFetch({ skellist: [{ key: "e1" }] })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, structure: false })
    await result.execute()

    expect(fetchMock.mock.calls.some(([u]) => u.includes("/structure"))).toBe(false)
    expect(result.data.value).toEqual([{ key: "e1" }])
    expect(result.structure.value).toEqual({})
  })

  it("structure: false ignores an inline structure over execute, next and filter", async () => {
    const inline = { name: { type: "str" } }
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (!url.includes("cursor=")) {
        return jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [], structure: inline })
      }
      return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [], structure: inline })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, structure: false })
    await result.execute()
    expect(result.structure.value).toEqual({})
    await result.next()
    expect(result.structure.value).toEqual({})
    await result.filter({ search: "x" })
    expect(result.structure.value).toEqual({})
    expect(fetchMock.mock.calls.some(([u]) => u.includes("/structure"))).toBe(false)
  })

  it("next() while the first page still loads /structure is a no-op and keeps the structure", async () => {
    let releaseStructure
    const heldStructure = new Promise((resolve) => (releaseStructure = resolve))
    const fetchMock = vi.fn().mockImplementation((url, init) => {
      const result = url.includes("/structure")
        ? heldStructure
        : Promise.resolve(jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [] }))
      // like the real fetch: an aborted signal rejects
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        result.then(resolve, reject)
      })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false })
    const first = result.execute()
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u.includes("/structure"))).toBe(true))
    await result.next()
    releaseStructure(jsonResponse({ viewSkel: { name: { type: "str" } } }))
    await first

    expect(Object.keys(result.structure.value)).toEqual(["name"])
    expect(result.data.value).toEqual([{ key: "p1" }])
    expect(fetchMock.mock.calls.filter(([u]) => u.includes("/list"))).toHaveLength(1)
  })

  describe("cached lists", () => {
    const opts = { immediate: false, cached: true, ttl: 3600 }

    it("a true reader takes no /structure request and writes no cache entry on a hit without inline structure", async () => {
      await clearCache()
      const fetchMock = makeFetch({ skellist: [{ key: "c1" }], viewSkel: { name: { type: "str" } } })
      vi.stubGlobal("fetch", fetchMock)
      const writer = useListFetch("items", { ...opts, structure: true })
      await writer.execute()
      expect(Object.keys(writer.structure.value)).toEqual(["name"])

      const putSpy = vi.spyOn(IDBObjectStore.prototype, "put")
      fetchMock.mockClear()
      const reader = useListFetch("items", { ...opts, structure: true })
      await reader.execute()

      expect(fetchMock).not.toHaveBeenCalled()
      expect(reader.data.value).toEqual([{ key: "c1" }])
      expect(reader.structure.value).toEqual({})
      expect(putSpy).not.toHaveBeenCalled()
      putSpy.mockRestore()
    })

    it("a false reader makes no /structure request on a hit", async () => {
      await clearCache()
      const fetchMock = makeFetch({ skellist: [{ key: "c1" }], viewSkel: { name: { type: "str" } } })
      vi.stubGlobal("fetch", fetchMock)
      await useListFetch("items", { ...opts, structure: true }).execute()
      fetchMock.mockClear()

      const reader = useListFetch("items", { ...opts, structure: false })
      await reader.execute()

      expect(fetchMock).not.toHaveBeenCalled()
      expect(reader.data.value).toEqual([{ key: "c1" }])
      expect(reader.structure.value).toEqual({})
    })

    // like the real fetch: an aborted signal rejects
    function abortable(signal, promise) {
      if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"))
      return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        promise.then(resolve, reject)
      })
    }

    it("a superseded cache miss does not finish the newer run", async () => {
      await clearCache()
      let releaseB
      const heldB = new Promise((resolve) => (releaseB = resolve))
      const fetchMock = vi.fn().mockImplementation((url, init) => abortable(init?.signal, heldB))
      vi.stubGlobal("fetch", fetchMock)

      const list = useListFetch("items", { ...opts, structure: false })
      const a = list.execute()
      const b = list.execute()
      await a
      expect(list.isFetching.value).toBe(true)
      releaseB(jsonResponse({ skellist: [{ key: "b1" }], cursor: "", orders: [] }))
      await b
      expect(list.isFetching.value).toBe(false)
      expect(list.data.value).toEqual([{ key: "b1" }])
    })
  })

  it("uses group in URL: list/{group}", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, group: "active" })
    await result.execute()
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/list/"))
    expect(url).toContain("/list/active")
  })

  it("uses custom url option", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, url: `${BASE}/custom/endpoint` })
    await result.execute()
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/custom/endpoint"))
    expect(url).toContain("/custom/endpoint")
  })

  it("uses custom renderer in URL", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, renderer: "xml" })
    await result.execute()
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/list"))
    expect(url).toContain("/xml/items/list")
  })

  it("immediate: false does not fetch until execute()", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    useListFetch("items", { immediate: false })
    await new Promise((r) => setTimeout(r, 50))

    const listCalls = fetchMock.mock.calls.filter(([u]) => u.includes("/list"))
    expect(listCalls.length).toBe(0)
  })

  it("returns structure from /structure endpoint", async () => {
    const viewSkel = { name: { type: "str" }, age: { type: "numeric" } }
    vi.stubGlobal("fetch", makeFetch({ viewSkel }))

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    expect(result.structure.value).toEqual(viewSkel)
  })

  it("liest die Struktur aus der HEUTIGEN Antwort von /structure", async () => {
    // /<modul>/structure renders like any other action:
    // { action: "structure.view", values, structure } — not { viewSkel }.
    const bones = { name: { type: "str" }, age: { type: "numeric" } }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) {
          return jsonResponse({ action: "structure.view", values: {}, structure: bones, errors: [] })
        }
        return jsonResponse({ skellist: [{ key: "e1" }], cursor: "", orders: [] })
      })
    )

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    expect(result.structure.value).toEqual(bones)
  })

  it("glättet eine Struktur in Paar-Form (json.bone.structure.keytuples)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) {
          return jsonResponse({
            action: "structure.view",
            values: {},
            structure: [
              ["name", { type: "str" }],
              ["age", { type: "numeric" }],
            ],
            errors: [],
          })
        }
        return jsonResponse({ skellist: [], cursor: "", orders: [] })
      })
    )

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    expect(result.structure.value).toEqual({ name: { type: "str" }, age: { type: "numeric" } })
  })

  it("nimmt die Struktur aus der Liste, wenn sie mitkommt", async () => {
    // With the flag `json.bone.structure.inlists` the list delivers it directly.
    const bones = { title: { type: "str" } }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: { veraltet: {} } })
        return jsonResponse({ skellist: [{ key: "e1" }], structure: bones, cursor: "", orders: [] })
      })
    )

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    expect(result.structure.value).toEqual(bones)
  })

  it("returns orders from response", async () => {
    vi.stubGlobal("fetch", makeFetch({ orders: ["name asc", "date desc"] }))

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    expect(result.orders.value).toEqual(["name asc", "date desc"])
  })

  it("execute() clears data synchronously before new fetch resolves", async () => {
    vi.stubGlobal("fetch", makeFetch({ skellist: [{ key: "e1" }] }))

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)
    expect(result.data.value).toEqual([{ key: "e1" }])

    // execute() clears data synchronously before the new fetch resolves
    result.execute()
    expect(result.data.value).toEqual([])
  })

  it("next() appends data and uses cursor", async () => {
    let callCount = 0
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        callCount++
        if (callCount === 1) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "page2", orders: [] })
        return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
      })
    )

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)
    expect(result.cursor.value).toBe("page2")

    await result.next()
    await waitUntilFinished(result)

    expect(result.data.value.map((e) => e.key)).toEqual(["p1", "p2"])
    expect(result.cursor.value).toBe("")
  })

  it("filter() calls execute() with new params", async () => {
    const fetchMock = makeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false })
    await result.filter({ category: "books" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls.find(([u]) => u.includes("/list"))
    expect(url).toContain("category=books")
  })

  it("reset() clears state without fetching", async () => {
    vi.stubGlobal("fetch", makeFetch({ skellist: [{ key: "e1" }] }))

    const result = useListFetch("items", { immediate: false })
    await result.execute()
    await waitUntilFinished(result)

    result.reset()
    expect(result.data.value).toEqual([])
    expect(result.cursor.value).toBe("")
    expect(result.orders.value).toEqual([])
  })

  it("cached: true stores response and serves cache hit", async () => {
    const fetchMock = makeFetch({ skellist: [{ key: "cached1" }] })
    vi.stubGlobal("fetch", fetchMock)

    // First fetch populates cache
    const r1 = useListFetch("items", { immediate: false, cached: true, ttl: 3600 })
    await r1.execute()
    await waitUntilFinished(r1)
    expect(r1.data.value).toEqual([{ key: "cached1" }])

    const firstCallCount = fetchMock.mock.calls.filter(([u]) => u.includes("/list")).length

    // Second instance should hit cache, not fetch
    const r2 = useListFetch("items", { immediate: false, cached: true, ttl: 3600 })
    await r2.execute()
    await waitUntilFinished(r2)
    expect(r2.data.value).toEqual([{ key: "cached1" }])

    const secondCallCount = fetchMock.mock.calls.filter(([u]) => u.includes("/list")).length
    expect(secondCallCount).toBe(firstCallCount) // no additional list fetch
  })

  it("execute() rejects with HTTPError on non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        return jsonResponse({}, 404)
      })
    )

    const result = useListFetch("items", { immediate: false })
    await expect(result.execute()).rejects.toBeInstanceOf(HTTPError)
    expect(result.error.value).toBeInstanceOf(HTTPError)
    expect(result.error.value.statusCode).toBe(404)
  })
})

// ─── useListFetchAll ──────────────────────────────────────────────────────────

describe("useListFetchAll", () => {
  it("auto-fetches all pages until cursor is empty", async () => {
    let page = 0
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        page++
        if (page === 1) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "next", orders: [] })
        if (page === 2) return jsonResponse({ skellist: [{ key: "p2" }], cursor: "next2", orders: [] })
        return jsonResponse({ skellist: [{ key: "p3" }], cursor: "", orders: [] })
      })
    )

    const result = useListFetchAll("items", { immediate: false })
    await result.execute()

    expect(result.data.value.map((e) => e.key)).toEqual(["p1", "p2", "p3"])
    expect(result.complete.value).toBe(true)
  })

  it("loads every page with immediate=true", async () => {
    let page = 0
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        page++
        if (page === 1) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "next", orders: [] })
        return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
      })
    )

    const result = useListFetchAll("items")

    await vi.waitFor(() => {
      if (!result.complete.value) throw new Error("not done")
    })
    expect(result.data.value.map((e) => e.key)).toEqual(["p1", "p2"])
  })

  it("stops at an empty page that repeats the cursor", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "end", orders: [] })
      return jsonResponse({ skellist: [], cursor: "end", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetchAll("items", { immediate: false })
    await result.execute()

    expect(result.data.value.map((e) => e.key)).toEqual(["p1"])
    expect(result.complete.value).toBe(true)
    expect(fetchMock.mock.calls.filter(([u]) => u.includes("/list")).length).toBe(2)
  })

  function listUrls(fetchMock) {
    return fetchMock.mock.calls.map(([u]) => u).filter((u) => u.includes("/list"))
  }

  it("sends limit=99 unless params set one", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      return jsonResponse({ skellist: [{ key: "p1" }], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    await useListFetchAll("items", { immediate: false }).execute()
    expect(listUrls(fetchMock)[0]).toContain("limit=99")

    fetchMock.mockClear()
    await useListFetchAll("items", { immediate: false, params: { limit: "10" } }).execute()
    const [url] = listUrls(fetchMock)
    expect(url).toContain("limit=10")
    expect(url).not.toContain("limit=99")
  })

  it("keeps the limit over nextAll(), filter() and reset()", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [] })
      return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetchAll("items", { immediate: false })
    await result.execute()
    await result.filter({ search: "x" })
    const urls = listUrls(fetchMock)
    expect(urls.length).toBe(4)
    for (const u of urls) expect(new URL(u, "http://x").searchParams.getAll("limit")).toEqual(["99"])

    fetchMock.mockClear()
    result.reset()
    await result.execute()
    const urls2 = listUrls(fetchMock)
    expect(urls2).toHaveLength(2)
    for (const u of urls2) expect(new URL(u, "http://x").searchParams.getAll("limit")).toEqual(["99"])
  })

  it("keeps the limit over a direct next()", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [] })
      return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetch("items", { immediate: false, limit: 10 })
    await result.execute()
    await result.next()
    const urls = listUrls(fetchMock)
    expect(urls.length).toBe(2)
    expect(urls[1]).toContain("cursor=c")
    for (const u of urls) expect(new URL(u, "http://x").searchParams.getAll("limit")).toEqual(["10"])
  })

  it("an explicit limit option wins over the default, limit: null sends none", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      return jsonResponse({ skellist: [], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    await useListFetchAll("items", { immediate: false, limit: 10 }).execute()
    expect(new URL(listUrls(fetchMock)[0], "http://x").searchParams.getAll("limit")).toEqual(["10"])

    fetchMock.mockClear()
    await useListFetchAll("items", { immediate: false, limit: null }).execute()
    expect(listUrls(fetchMock)[0]).not.toContain("limit")
  })

  it("rejects a limit that is not a positive integer or null", () => {
    for (const bad of [0, -1, 1.5, "10", NaN]) {
      expect(() => useListFetchAll("items", { immediate: false, limit: bad })).toThrow(TypeError)
    }
  })

  it("merges the query of a custom url with params and the limit", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [] })
      return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetchAll("items", {
      immediate: false,
      url: `${BASE}/json/items/list?tenant=a#frag`,
      params: { search: "x" },
    })
    await result.execute()
    const urls = listUrls(fetchMock)
    expect(urls.length).toBe(2)
    for (const u of urls) {
      expect(u.split("?").length).toBe(2)
      expect(u.endsWith("#frag")).toBe(true)
      const sp = new URL(u, "http://x").searchParams
      expect(sp.getAll("limit")).toEqual(["99"])
      expect(sp.get("tenant")).toBe("a")
      expect(sp.get("search")).toBe("x")
    }
    expect(new URL(urls[1], "http://x").searchParams.get("cursor")).toBe("c")
  })

  it("params replace cursor and limit of the custom url (one value each)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=next")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "next", orders: [] })
      return jsonResponse({ skellist: [{ key: "p2" }], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetchAll("items", {
      immediate: false,
      url: `${BASE}/json/items/list?cursor=start&limit=5`,
      params: { limit: 10, tag: ["a", "b"] },
    })
    await result.execute()
    // first request: the fixed cursor of the url stays, the limit of params wins
    const first = new URL(listUrls(fetchMock)[0], "http://x").searchParams
    expect(first.getAll("cursor")).toEqual(["start"])
    expect(first.getAll("limit")).toEqual(["10"])
    expect(first.getAll("tag")).toEqual(["a", "b"])
    // following page: the new cursor replaces the fixed one
    const urls = listUrls(fetchMock)
    expect(urls).toHaveLength(2)
    const second = new URL(urls[1], "http://x").searchParams
    expect(second.getAll("cursor")).toEqual(["next"])
    expect(second.getAll("limit")).toEqual(["10"])
  })

  it("a limit in the custom url is not doubled", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      return jsonResponse({ skellist: [], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    await useListFetchAll("items", { immediate: false, url: `${BASE}/json/items/list?limit=5` }).execute()
    expect(new URL(listUrls(fetchMock)[0], "http://x").searchParams.getAll("limit")).toEqual(["5"])
  })

  it("sends a custom url without changes byte for byte", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      return jsonResponse({ skellist: [], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const url = `${BASE}/json/items/list?q=a%20b~`
    await useListFetchAll("items", { immediate: false, url, limit: null }).execute()
    expect(listUrls(fetchMock)).toEqual([url])
  })

  it("keeps the query of a custom url byte for byte and adds one limit", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      return jsonResponse({ skellist: [], cursor: "", orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    await useListFetchAll("items", { immediate: false, url: `${BASE}/json/items/list?q=a%20b~&x=1#f` }).execute()
    expect(listUrls(fetchMock)).toEqual([`${BASE}/json/items/list?q=a%20b~&x=1&limit=99#f`])
  })

  it("stops after an exactly full last page, for both server protocols", async () => {
    const full = Array.from({ length: 99 }, (_, i) => ({ key: `k${i}` }))
    // new core: no cursor on the last page; old core: repeated cursor on an empty page
    for (const protocol of ["no-cursor", "repeated-cursor"]) {
      const fetchMock = vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        if (!url.includes("cursor=")) {
          return jsonResponse({
            skellist: full,
            orders: [],
            ...(protocol === "repeated-cursor" ? { cursor: "end" } : {}),
          })
        }
        return jsonResponse({ skellist: [], cursor: "end", orders: [] })
      })
      vi.stubGlobal("fetch", fetchMock)

      const result = useListFetchAll("items", { immediate: false })
      await result.execute()
      expect(result.data.value.length).toBe(99)
      expect(result.complete.value).toBe(true)
      expect(listUrls(fetchMock).length).toBe(protocol === "no-cursor" ? 1 : 2)
    }
  })

  it("stops when the last page has no cursor", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "c", orders: [] })
      return jsonResponse({ skellist: [{ key: "p2" }], orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useListFetchAll("items", { immediate: false })
    await result.execute()

    expect(listUrls(fetchMock).length).toBe(2)
    expect(result.data.value.map((e) => e.key)).toEqual(["p1", "p2"])
    expect(result.complete.value).toBe(true)
  })

  it("execute() rejects when a later page fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
        if (!url.includes("cursor=")) return jsonResponse({ skellist: [{ key: "p1" }], cursor: "next", orders: [] })
        return jsonResponse({}, 500)
      })
    )

    const result = useListFetchAll("items", { immediate: false })
    await expect(result.execute()).rejects.toBeInstanceOf(HTTPError)
    expect(result.data.value.map((e) => e.key)).toEqual(["p1"])
  })
})

// ─── useTreeFetch ─────────────────────────────────────────────────────────────

function makeTreeFetch({ nodeCursor = "", leafCursor = "" } = {}) {
  let nodePage = 0
  let leafPage = 0
  return vi.fn().mockImplementation(async (url) => {
    if (url.includes("/structure")) return jsonResponse({ viewNodeSkel: { name: {} }, viewLeafSkel: { file: {} } })
    if (url.includes("skelType=node")) {
      nodePage++
      return jsonResponse({
        skellist: [{ key: `n${nodePage}` }],
        cursor: nodePage === 1 ? nodeCursor : "",
        orders: [],
      })
    }
    if (url.includes("skelType=leaf")) {
      leafPage++
      return jsonResponse({
        skellist: [{ key: `l${leafPage}` }],
        cursor: leafPage === 1 ? leafCursor : "",
        orders: [],
      })
    }
    throw new Error(`unexpected url ${url}`)
  })
}

describe("useTreeFetch", () => {
  it("fetches nodes and leaves of a parent and combines them", async () => {
    const fetchMock = makeTreeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const tree = useTreeFetch("files", { parententry: "root1" })
    await waitUntilFinished(tree)

    const listUrls = fetchMock.mock.calls.map(([u]) => u).filter((u) => u.includes("/list"))
    expect(listUrls).toHaveLength(2)
    expect(listUrls.some((u) => u.includes("skelType=node") && u.includes("parententry=root1"))).toBe(true)
    expect(listUrls.some((u) => u.includes("skelType=leaf") && u.includes("parententry=root1"))).toBe(true)

    expect(tree.nodes.data.value).toEqual([{ key: "n1" }])
    expect(tree.leaves.data.value).toEqual([{ key: "l1" }])
    expect(tree.data.value).toEqual([
      { key: "n1", skelType: "node" },
      { key: "l1", skelType: "leaf" },
    ])
    expect(tree.structure.value).toEqual({ node: { name: {} }, leaf: { file: {} } })
    expect(tree.hasMore.value).toBe(false)
    expect(tree.error.value).toBeNull()
  })

  it("next() paginates nodes first, then leaves", async () => {
    vi.stubGlobal("fetch", makeTreeFetch({ nodeCursor: "n-more", leafCursor: "l-more" }))

    const tree = useTreeFetch("files", { parententry: "root1" })
    await waitUntilFinished(tree)
    expect(tree.hasMore.value).toBe(true)

    await tree.next()
    await waitUntilFinished(tree)
    expect(tree.nodes.data.value.map((e) => e.key)).toEqual(["n1", "n2"])
    expect(tree.leaves.data.value.map((e) => e.key)).toEqual(["l1"])
    expect(tree.hasMore.value).toBe(true)

    await tree.next()
    await waitUntilFinished(tree)
    expect(tree.leaves.data.value.map((e) => e.key)).toEqual(["l1", "l2"])
    expect(tree.hasMore.value).toBe(false)
  })

  it("open() re-fetches both lists for a new parententry, keeping other params", async () => {
    const fetchMock = makeTreeFetch()
    vi.stubGlobal("fetch", fetchMock)

    const tree = useTreeFetch("files", { parententry: "root1", params: { orderby: "name" } })
    await waitUntilFinished(tree)

    await tree.open("sub1")
    await waitUntilFinished(tree)

    const listUrls = fetchMock.mock.calls.map(([u]) => u).filter((u) => u.includes("parententry=sub1"))
    expect(listUrls).toHaveLength(2)
    expect(listUrls.every((u) => u.includes("orderby=name"))).toBe(true)
    expect(listUrls.some((u) => u.includes("skelType=node"))).toBe(true)
    expect(listUrls.some((u) => u.includes("skelType=leaf"))).toBe(true)
    expect(tree.data.value.map((e) => e.key)).toEqual(["n2", "l2"])
  })

  it("all: true fetches every page of both lists", async () => {
    vi.stubGlobal("fetch", makeTreeFetch({ nodeCursor: "n-more", leafCursor: "l-more" }))

    const tree = useTreeFetch("files", { parententry: "root1", all: true })
    await vi.waitFor(() => {
      if (tree.data.value.length !== 4) throw new Error("not all pages yet")
    })
    expect(tree.data.value.map((e) => e.key)).toEqual(["n1", "n2", "l1", "l2"])
    expect(tree.hasMore.value).toBe(false)
  })

  it("reset() clears both lists", async () => {
    vi.stubGlobal("fetch", makeTreeFetch())

    const tree = useTreeFetch("files", { parententry: "root1" })
    await waitUntilFinished(tree)
    tree.reset()
    expect(tree.data.value).toEqual([])
    expect(tree.structure.value).toEqual({ node: {}, leaf: {} })
  })
})

// ─── useViewFetch ─────────────────────────────────────────────────────────────

describe("useViewFetch", () => {
  it("GETs /json/{controller}/view with data params as query string", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: { key: "v1", name: "Test" } }))
    vi.stubGlobal("fetch", fetchMock)

    const result = useViewFetch("items", "/", { key: "v1" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain(`${BASE}/json/items/view`)
    expect(url).toContain("key=v1")
  })

  it("cached: true returns cache hit without re-fetching", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: { key: "cv1" } }))
    vi.stubGlobal("fetch", fetchMock)

    const r1 = useViewFetch("items", "/", { key: "cv1" }, { cached: true, ttl: 3600 })
    await waitUntilFinished(r1)
    // body is normalized to the canonical v2 envelope: entity payload in `data`
    expect(r1.data.value.data).toEqual({ key: "cv1" })
    expect(r1.data.value.version).toBe(2)

    const callCountAfterFirst = fetchMock.mock.calls.length

    const r2 = useViewFetch("items", "/", { key: "cv1" }, { cached: true, ttl: 3600 })
    await waitUntilFinished(r2)
    expect(r2.data.value.data).toEqual({ key: "cv1" })
    expect(fetchMock.mock.calls.length).toBe(callCountAfterFirst) // no new fetch
  })

  it("sets HTTPError on non-ok response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 404)))

    const result = useViewFetch("items", "/", { key: "missing" })
    await waitUntilFinished(result)

    expect(result.error.value).toBeInstanceOf(HTTPError)
    expect(result.error.value.statusCode).toBe(404)
  })

  it("execute() rejects with HTTPError on non-ok response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 404)))

    const result = useViewFetch("items", "/", { key: "missing" }, { immediate: false })
    await expect(result.execute()).rejects.toBeInstanceOf(HTTPError)
    expect(result.error.value).toBeInstanceOf(HTTPError)
    expect(result.error.value.statusCode).toBe(404)
  })
})

// ─── useStructureFetch ────────────────────────────────────────────────────────

describe("useStructureFetch", () => {
  it("GETs /json/{controller}/structure", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ viewSkel: { title: { type: "str" } } }))
    vi.stubGlobal("fetch", fetchMock)

    const result = useStructureFetch("items", "/")
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain(`${BASE}/json/items/structure`)
  })
})

// ─── useEditFetch ─────────────────────────────────────────────────────────────

describe("useEditFetch", () => {
  it("POSTs FormData with skey to /json/{controller}/edit", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-edit"])
      return jsonResponse({ action: "editSuccess", values: { key: "k1" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useEditFetch("items", "/", { key: "k1", name: "Updated" })
    await waitUntilFinished(result)

    const [editUrl, editOptions] = fetchMock.mock.calls.find(([u]) => u.includes("/edit"))
    expect(editUrl).toContain(`${BASE}/json/items/edit`)
    expect(editOptions.method).toBe("POST")
    expect(editOptions.body).toBeInstanceOf(FormData)
    expect(editOptions.body.get("skey")).toBe("sk-edit")
    expect(editOptions.body.get("name")).toBe("Updated")
  })

  it("invalidates cache by entity key after success", async () => {
    // Pre-populate cache
    await setCached(`${BASE}/json/items/view?key=k1`, { values: { key: "k1" } }, ["k1"])
    expect(
      await import("../../src/request/cache.js").then((m) => m.getCached(`${BASE}/json/items/view?key=k1`, 0))
    ).not.toBeNull()

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk-inv"])
        return jsonResponse({ action: "editSuccess", values: { key: "k1" } })
      })
    )

    const result = useEditFetch("items", "/", { key: "k1" })
    await waitUntilFinished(result)

    const cached = await import("../../src/request/cache.js").then((m) =>
      m.getCached(`${BASE}/json/items/view?key=k1`, 0)
    )
    expect(cached).toBeNull()
  })

  it("sends credentials: include", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk"])
      return jsonResponse({ action: "editSuccess", values: {} })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useEditFetch("items", "/", {})
    await waitUntilFinished(result)

    const [, options] = fetchMock.mock.calls.find(([u]) => u.includes("/edit"))
    expect(options.credentials).toBe("include")
  })

  it("null values are omitted from FormData", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk"])
        return jsonResponse({ action: "editSuccess", values: {} })
      })
    )

    const result = useEditFetch("items", "/", { name: "x", emptyField: null })
    await waitUntilFinished(result)

    const [, options] = vi.mocked(globalThis.fetch).mock.calls.find(([u]) => u.includes("/edit"))
    // null should not appear as the string "null"
    expect(options.body.get("emptyField")).toBeNull()
    expect(options.body.get("name")).toBe("x")
  })
})

// ─── useAddFetch ──────────────────────────────────────────────────────────────

describe("useAddFetch", () => {
  it("POSTs to /json/{controller}/add with skey", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-add"])
      return jsonResponse({ action: "addSuccess", values: { key: "new-key" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useAddFetch("items", "/", { name: "New Item" })
    await waitUntilFinished(result)

    const [addUrl, addOptions] = fetchMock.mock.calls.find(([u]) => u.includes("/add"))
    expect(addUrl).toContain(`${BASE}/json/items/add`)
    expect(addOptions.body.get("skey")).toBe("sk-add")
  })

  it("clears cache by controller prefix after success", async () => {
    const listKey = `${BASE}/json/items/list`
    await setCached(listKey, { skellist: [] }, [])

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk-add"])
        return jsonResponse({ action: "addSuccess", values: { key: "new-key" } })
      })
    )

    const result = useAddFetch("items", "/", { name: "New" })
    await waitUntilFinished(result)

    const cached = await import("../../src/request/cache.js").then((m) => m.getCached(listKey, 0))
    expect(cached).toBeNull()
  })
})

describe("useAddFetch cache", () => {
  it("clears the module's lists in every language and version, nothing else", async () => {
    const { getCached } = await import("../../src/request/cache.js")
    const keys = {
      plain: `${BASE}/json/items/list`,
      lang: `${BASE}/de/json/items/list?limit=99`,
      version: `${BASE}/json/v2/items/list`,
      otherModule: `${BASE}/json/other/list`,
      nestedModule: `${BASE}/json/shop/items/list`,
    }
    for (const key of Object.values(keys)) await setCached(key, { skellist: [] }, [])
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk-add"])
        return jsonResponse({ action: "addSuccess", values: { key: "new-key" } })
      })
    )

    await waitUntilFinished(useAddFetch("items", "/", { name: "New" }))

    const left = {}
    for (const [name, key] of Object.entries(keys)) left[name] = (await getCached(key, 0)) !== null
    expect(left).toEqual({ plain: false, lang: false, version: false, otherModule: true, nestedModule: true })
  })
})

// ─── useDeleteFetch ───────────────────────────────────────────────────────────

describe("useDeleteFetch", () => {
  it("POSTs to /json/{controller}/delete with skey and invalidates", async () => {
    const viewKey = `${BASE}/json/items/view?key=del1`
    await setCached(viewKey, { values: { key: "del1" } }, ["del1"])

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk-del"])
        return jsonResponse({ action: "deleteSuccess", values: { key: "del1" } })
      })
    )

    const result = useDeleteFetch("items", "/", { key: "del1" })
    await waitUntilFinished(result)

    const [delUrl] = vi.mocked(globalThis.fetch).mock.calls.find(([u]) => u.includes("/delete"))
    expect(delUrl).toContain(`${BASE}/json/items/delete`)

    const cached = await import("../../src/request/cache.js").then((m) => m.getCached(viewKey, 0))
    expect(cached).toBeNull()
  })
})

// ─── useCloneFetch ────────────────────────────────────────────────────────────

describe("useCloneFetch", () => {
  it("List: POSTs key with skey to /json/{controller}/clone and clears controller cache", async () => {
    const listKey = `${BASE}/json/items/list`
    await setCached(listKey, { skellist: [] }, [])

    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-clone"])
      return jsonResponse({ action: "cloneSuccess", values: { key: "cloned" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useCloneFetch("items", "/", { key: "src1", name: "Copy" })
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls.find(([u]) => u.includes("/clone"))
    expect(url).toContain(`${BASE}/json/items/clone`)
    expect(options.method).toBe("POST")
    expect(options.body.get("key")).toBe("src1")
    expect(options.body.get("skey")).toBe("sk-clone")
    expect(result.data.value.action).toBe("clone")
    expect(result.data.value.status).toBe("success")

    const cached = await import("../../src/request/cache.js").then((m) => m.getCached(listKey, 0))
    expect(cached).toBeNull()
  })

  it("Tree: passes skelType and parententry in the body", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-clone"])
      return jsonResponse({ action: "cloneSuccess", values: { key: "cloned" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useCloneFetch("files", "/", { skelType: "node", key: "n1", parententry: "root1" })
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls.find(([u]) => u.includes("/clone"))
    expect(url).toContain(`${BASE}/json/files/clone`)
    expect(options.body.get("skelType")).toBe("node")
    expect(options.body.get("parententry")).toBe("root1")
  })
})

// ─── usePreviewFetch ──────────────────────────────────────────────────────────

describe("usePreviewFetch", () => {
  it("POSTs values with skey to /json/{controller}/preview", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-prev"])
      return jsonResponse({ action: "view", values: { name: "Draft" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = usePreviewFetch("items", "/", { name: "Draft" })
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls.find(([u]) => u.includes("/preview"))
    expect(url).toContain(`${BASE}/json/items/preview`)
    expect(options.method).toBe("POST")
    expect(options.body.get("name")).toBe("Draft")
    expect(options.body.get("skey")).toBe("sk-prev")
    expect(result.data.value.data).toEqual({ name: "Draft" })
  })
})

// ─── useMoveFetch ─────────────────────────────────────────────────────────────

describe("useMoveFetch", () => {
  it("POSTs skelType/key/parentNode with skey and invalidates entity + controller cache", async () => {
    const viewKey = `${BASE}/json/files/view?key=leaf1&skelType=leaf`
    const listKey = `${BASE}/json/files/list?skelType=leaf&parententry=old`
    await setCached(viewKey, { values: { key: "leaf1" } }, ["leaf1"])
    await setCached(listKey, { skellist: [] }, [])

    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk-move"])
      return jsonResponse({ action: "moveSuccess", values: { key: "leaf1", parententry: "new" } })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = useMoveFetch("files", "/", { skelType: "leaf", key: "leaf1", parentNode: "new", sortindex: 5 })
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls.find(([u]) => u.includes("/move"))
    expect(url).toContain(`${BASE}/json/files/move`)
    expect(options.method).toBe("POST")
    expect(options.body.get("skelType")).toBe("leaf")
    expect(options.body.get("key")).toBe("leaf1")
    expect(options.body.get("parentNode")).toBe("new")
    expect(options.body.get("sortindex")).toBe("5")
    expect(options.body.get("skey")).toBe("sk-move")
    expect(result.data.value.action).toBe("move")
    expect(result.data.value.status).toBe("success")

    const cache = await import("../../src/request/cache.js")
    expect(await cache.getCached(viewKey, 0)).toBeNull()
    expect(await cache.getCached(listKey, 0)).toBeNull()
  })
})

// ─── useListRootNodesFetch ────────────────────────────────────────────────────

describe("useListRootNodesFetch", () => {
  it("GETs /json/{controller}/listRootNodes and returns the plain array", async () => {
    const rootNodes = [{ name: "Default", key: "root1" }]
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(rootNodes))
    vi.stubGlobal("fetch", fetchMock)

    const result = useListRootNodesFetch("files")
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(`${BASE}/json/files/listRootNodes`)
    expect(options.method).toBe("GET")
    expect(result.data.value).toEqual(rootNodes)
  })
})

// ─── createControllerFetch options ───────────────────────────────────────────

describe("createControllerFetch options", () => {
  it("version: adds version segment to URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { version: "v2" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain("/v2/")
  })

  it("query: appends extra query string to a GET url", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { query: "token=abc&foo=bar" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain("token=abc")
    expect(url).toContain("foo=bar")
  })

  it("GET: sends an array in data as repeated params, as the server expects for a list", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "costs" })
    const result = useFetch("items", "/", { key: ["a", "b"], other: "x" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    const params = new URL(url).searchParams
    expect(params.getAll("key")).toEqual(["a", "b"])
    expect(params.get("other")).toBe("x")
  })

  it("query: sends an array in a query object as repeated params", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { query: { key: ["a", "b"] } })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(new URL(url).searchParams.getAll("key")).toEqual(["a", "b"])
  })

  it("GET: takes data given as URLSearchParams unchanged", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "costs" })
    const data = new URLSearchParams([
      ["key", "a"],
      ["key", "b"],
    ])
    const result = useFetch("items", "/", data)
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(new URL(url).searchParams.getAll("key")).toEqual(["a", "b"])
  })

  it("query: appends to a POST url without leaking into the body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ action: "editSuccess", values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    // secure defaults to false here → no skey fetch
    const useFetch = createControllerFetch({ endpoint: "edit", method: "POST" })
    const result = useFetch("items", "/", { name: "x" }, { query: "token=abc" })
    await waitUntilFinished(result)

    const [url, options] = fetchMock.mock.calls.find(([u]) => u.includes("/edit"))
    expect(url).toContain("token=abc")
    expect(options.body).toBeInstanceOf(FormData)
    expect(options.body.get("name")).toBe("x")
    expect(options.body.get("token")).toBeNull() // query stays in the URL, not the body
  })

  it("lang: adds lang segment to URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { lang: "de" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain("/de/")
  })

  it("renderer: uses custom renderer in URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { renderer: "vi" })
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain("/vi/items/view")
  })

  it("headers: custom headers are merged into request", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk"])
      return jsonResponse({ action: "editSuccess", values: {} })
    })
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "edit", method: "POST", secure: true })
    const result = useFetch("items", "/", {}, { headers: { "X-Custom": "test-value" } })
    await waitUntilFinished(result)

    const [, options] = fetchMock.mock.calls.find(([u]) => u.includes("/edit"))
    // the request layer hands the headers on lower-cased (via Headers); fetch treats names case-insensitively
    expect(new Headers(options.headers).get("X-Custom")).toBe("test-value")
  })

  it("mode: sets fetch mode option", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch("items", "/", {}, { mode: "cors" })
    await waitUntilFinished(result)

    const [, options] = fetchMock.mock.calls[0]
    expect(options.mode).toBe("cors")
  })

  it("controller as array: joins with slashes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ values: {} }))
    vi.stubGlobal("fetch", fetchMock)

    const useFetch = createControllerFetch({ endpoint: "view" })
    const result = useFetch(["category", "items"], "/")
    await waitUntilFinished(result)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain("/json/category/items/view")
  })
})

// ─── uploadFile ───────────────────────────────────────────────────────────────

describe("uploadFile", () => {
  it("performs three-step upload: getUploadURL → storage → file/add", async () => {
    const uploadUrl = "https://storage.googleapis.com/upload/abc"
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3", "sk4"])
      if (url.includes("/getUploadURL")) return jsonResponse({ values: { uploadUrl, uploadKey: "upload-key" } })
      if (url.includes("/file/add"))
        return jsonResponse({ action: "addSuccess", values: { key: "file-key", name: "test.jpg" } })
      // storage upload (no-cors)
      return { ok: true, status: 200, json: () => Promise.resolve(null) }
    })
    vi.stubGlobal("fetch", fetchMock)

    const file = new File(["hello"], "test.jpg", { type: "image/jpeg" })
    const values = await uploadFile(file)

    expect(values).toEqual({ key: "file-key", name: "test.jpg" })

    const urlCalls = fetchMock.mock.calls.map(([u]) => u)
    expect(urlCalls.some((u) => u.includes("/getUploadURL"))).toBe(true)
    expect(urlCalls.some((u) => u === uploadUrl)).toBe(true)
    expect(urlCalls.some((u) => u.includes("/file/add"))).toBe(true)
  })

  it("uses no-cors mode for storage upload", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3", "sk4"])
      if (url.includes("/getUploadURL"))
        return jsonResponse({ values: { uploadUrl: "https://storage.example.com/upload", uploadKey: "k" } })
      if (url.includes("/file/add")) return jsonResponse({ action: "addSuccess", values: {} })
      return { ok: true, status: 200, json: () => Promise.resolve(null) }
    })
    vi.stubGlobal("fetch", fetchMock)

    const file = new File(["data"], "file.bin", { type: "application/octet-stream" })
    await uploadFile(file)

    const storageCall = fetchMock.mock.calls.find(([u]) => u.includes("storage.example.com"))
    expect(storageCall[1].mode).toBe("no-cors")
  })

  it("passes the abort signal to all three requests", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3", "sk4"])
      if (url.includes("/getUploadURL"))
        return jsonResponse({ values: { uploadUrl: "https://storage.example.com/upload", uploadKey: "k" } })
      if (url.includes("/file/add")) return jsonResponse({ action: "addSuccess", values: {} })
      return { ok: true, status: 200, json: () => Promise.resolve(null) }
    })
    vi.stubGlobal("fetch", fetchMock)
    const { signal } = new AbortController()

    await uploadFile(new File(["data"], "file.bin"), { signal })

    const uploadCalls = fetchMock.mock.calls.filter(([u]) => !u.includes("/skey"))
    expect(uploadCalls).toHaveLength(3)
    expect(uploadCalls.every(([, opts]) => opts.signal === signal)).toBe(true)
  })

  it("passes target and publicUpload to getUploadURL", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3", "sk4"])
      if (url.includes("/getUploadURL"))
        return jsonResponse({ values: { uploadUrl: "https://storage.example.com/upload", uploadKey: "k" } })
      if (url.includes("/file/add")) return jsonResponse({ action: "addSuccess", values: {} })
      return { ok: true, status: 200, json: () => Promise.resolve(null) }
    })
    vi.stubGlobal("fetch", fetchMock)

    const file = new File(["x"], "x.txt", { type: "text/plain" })
    await uploadFile(file, { target: "node-key", publicUpload: true })

    const [, opts] = fetchMock.mock.calls.find(([u]) => u.includes("/getUploadURL"))
    expect(opts.body.get("node")).toBe("node-key")
    expect(opts.body.get("public")).toBe("true")
  })

  it("throws when getUploadURL fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk1", "sk2"])
        return { ok: false, status: 500, json: () => Promise.resolve(null) }
      })
    )

    const file = new File(["x"], "x.txt")
    await expect(uploadFile(file)).rejects.toThrow("getUploadURL failed")
  })
})

describe("useTreeFetch — parententry bleibt über filter()/next() erhalten", () => {
  it("filter mit parententry + anschließende next()-Seiten tragen Ort und amount", async () => {
    let call = 0
    const urls = []
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        urls.push(url)
        if (url.includes("/structure")) return jsonResponse({ viewNodeSkel: {}, viewLeafSkel: {} })
        call++
        return jsonResponse({ skellist: [{ key: `e${call}` }], cursor: call < 8 ? `c${call}` : "", orders: [] })
      })
    )
    const tree = useTreeFetch("files", { params: { limit: 10 }, immediate: false })
    await tree.open("root-1")
    // Page size change: new limit, location MUST be included (ViurBrowser currentParams)
    await tree.filter({ limit: 50, parententry: "root-1" })
    await tree.next()
    await tree.next()

    const afterFilter = urls.filter((u) => u.includes("/list") && u.includes("limit=50"))
    expect(afterFilter.length).toBeGreaterThanOrEqual(3)
    for (const url of afterFilter) {
      expect(url, url).toContain("parententry=root-1")
    }
  })
})

describe("useTreeFetch — nextAll lädt beide Listen vollständig", () => {
  function staleCursorServer(nodePages, leafPages) {
    let nodeCalls = 0
    let leafCalls = 0
    return vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewNodeSkel: {}, viewLeafSkel: {} })
      if (url.includes("skelType=node")) {
        nodeCalls++
        // last "page": empty, but with the SAME cursor marker (ViUR end)
        if (nodeCalls > nodePages) return jsonResponse({ skellist: [], cursor: `n${nodePages}`, orders: [] })
        return jsonResponse({ skellist: [{ key: `n-${nodeCalls}` }], cursor: `n${nodeCalls}`, orders: [] })
      }
      leafCalls++
      if (leafCalls > leafPages) return jsonResponse({ skellist: [], cursor: `l${leafPages}`, orders: [] })
      return jsonResponse({ skellist: [{ key: `l-${leafCalls}` }], cursor: `l${leafCalls}`, orders: [] })
    })
  }

  it("nextAll() lädt Nodes UND Leaves bis zum Ende (stale-Cursor-Abschluss)", async () => {
    vi.stubGlobal("fetch", staleCursorServer(3, 2))
    const tree = useTreeFetch("files", { parententry: "root-1", immediate: false })
    await tree.execute()
    await tree.nextAll()
    expect(tree.data.value.map((e) => e.key)).toEqual(["n-1", "n-2", "n-3", "l-1", "l-2"])
    expect(tree.hasMore.value).toBe(false)
    expect(tree.complete.value).toBe(true)
  })

  it("next() bleibt nicht am Nodes-Ende hängen, sondern lädt danach Leaves", async () => {
    vi.stubGlobal("fetch", staleCursorServer(1, 2))
    const tree = useTreeFetch("files", { parententry: "root-1", immediate: false })
    await tree.execute() // page 1 of both lists
    await tree.next() // nodes: empty page with old cursor → exhausted → leaves page 2
    expect(tree.data.value.map((e) => e.key)).toEqual(["n-1", "l-1", "l-2"])
    await tree.next()
    expect(tree.hasMore.value).toBe(false)
  })
})

describe("useListFetch — next(pages) / nextAll", () => {
  function pagedServer(pages) {
    let calls = 0
    return vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: {} })
      calls++
      // end: empty page with the same cursor marker (ViUR behavior)
      if (calls > pages) return jsonResponse({ skellist: [], cursor: `c${pages}`, orders: [] })
      return jsonResponse({ skellist: [{ key: `e${calls}` }], cursor: `c${calls}`, orders: [] })
    })
  }

  it("next(3) lädt drei Seiten", async () => {
    vi.stubGlobal("fetch", pagedServer(10))
    const list = useListFetch("items", { immediate: false })
    await list.execute()
    await list.next(3)
    expect(list.data.value.map((e) => e.key)).toEqual(["e1", "e2", "e3", "e4"])
    expect(list.cursor.value).toBe("c4")
  })

  it("nextAll() lädt bis zum Stale-Cursor-Ende und löscht den Cursor", async () => {
    vi.stubGlobal("fetch", pagedServer(4))
    const list = useListFetch("items", { immediate: false })
    expect(list.complete.value).toBe(false)
    await list.execute()
    expect(list.complete.value).toBe(false) // cursor open
    await list.nextAll()
    expect(list.data.value.map((e) => e.key)).toEqual(["e1", "e2", "e3", "e4"])
    expect(list.cursor.value).toBe("")
    expect(list.complete.value).toBe(true)
  })

  it("next() über das Ende hinaus bleibt harmlos", async () => {
    vi.stubGlobal("fetch", pagedServer(1))
    const list = useListFetch("items", { immediate: false })
    await list.execute()
    await list.nextAll()
    await list.next()
    expect(list.data.value.map((e) => e.key)).toEqual(["e1"])
  })
})

describe("useListFetch — superseded runs do not write", () => {
  it("a response that arrives after execute() does not overwrite the newer list", async () => {
    let releaseStructure
    const structureGate = new Promise((resolve) => (releaseStructure = resolve))
    let structureCalls = 0
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) {
        structureCalls++
        // the first run hangs between list response and structure response
        if (structureCalls === 1) await structureGate
        return jsonResponse({ viewSkel: {} })
      }
      const tenant = new URL(url).searchParams.get("tenant")
      return jsonResponse({ skellist: [{ key: `${tenant}1` }], cursor: `${tenant}-cursor`, orders: [] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const list = useListFetch("items", { immediate: false, params: { tenant: "a" } })
    const first = list.execute()
    await vi.waitFor(() => expect(structureCalls).toBe(1))

    await list.filter({ tenant: "b" })
    expect(list.data.value).toEqual([{ key: "b1" }])

    releaseStructure()
    await first
    expect(list.data.value).toEqual([{ key: "b1" }])
    expect(list.cursor.value).toBe("b-cursor")
  })

  it("aborting a running request is not reported as an error", async () => {
    const fetchMock = vi.fn().mockImplementation((url, options) => {
      if (url.includes("/structure")) return Promise.resolve(jsonResponse({ viewSkel: {} }))
      if (new URL(url).searchParams.get("tenant") === "a") {
        // like the real fetch: reject at once on an already aborted signal
        return new Promise((_, reject) => {
          const fail = () => reject(new DOMException("aborted", "AbortError"))
          if (options.signal.aborted) fail()
          else options.signal.addEventListener("abort", fail)
        })
      }
      return Promise.resolve(jsonResponse({ skellist: [{ key: "b1" }], cursor: "", orders: [] }))
    })
    vi.stubGlobal("fetch", fetchMock)

    const list = useListFetch("items", { immediate: false, params: { tenant: "a" } })
    const first = list.execute()
    await list.filter({ tenant: "b" })
    await first

    expect(list.data.value).toEqual([{ key: "b1" }])
    expect(list.error.value).toBeNull()
  })
})

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}

describe("useListFetch — cache hits take the guarded path of a response", () => {
  const opts = { immediate: false, cached: true, ttl: 3600 }
  const listEnvelope = (data, { cursor = "", orders = [], structure } = {}) => ({
    version: 2,
    datatype: "list",
    data,
    meta: { cursor, orders },
    ...(structure ? { structure } : {}),
  })

  it("a hit that arrives after reset() writes nothing", async () => {
    await setCached(`${BASE}/json/items/list`, listEnvelope([{ key: "old" }], { cursor: "c-old" }))
    vi.stubGlobal("fetch", vi.fn())
    const list = useListFetch("items", { ...opts, structure: false })

    const run = list.execute()
    list.reset()
    await run

    expect(list.data.value).toEqual([])
    expect(list.cursor.value).toBe("")
  })

  // written by a list whose server answered with a bare array, or by a GET of
  // createControllerFetch under the same url (listRootNodes answers with one)
  it("a hit on a bare array entry serves the array as the list", async () => {
    await setCached(`${BASE}/json/items/list`, [{ key: "r1" }, { key: "r2" }])
    vi.stubGlobal("fetch", vi.fn())
    const list = useListFetch("items", { ...opts, structure: false })

    await list.execute()

    expect(list.data.value).toEqual([{ key: "r1" }, { key: "r2" }])
    expect(list.cursor.value).toBe("")
  })

  it.each(["data", "cursor"])("a hit stops writing once a watcher on %s restarts the list", async (watched) => {
    await setCached(
      `${BASE}/json/items/list`,
      listEnvelope([{ key: "x1" }], { cursor: "c9", orders: [["name", "asc"]] })
    )
    vi.stubGlobal("fetch", vi.fn())
    const list = useListFetch("items", { ...opts, structure: false })
    let restarted = false
    watch(
      list[watched],
      (value) => {
        if (value.length && !restarted) {
          restarted = true
          list.reset()
        }
      },
      { flush: "sync" }
    )

    await list.execute()

    expect(restarted).toBe(true)
    expect(list.data.value).toEqual([])
    expect(list.cursor.value).toBe("")
    expect(list.orders.value).toEqual([])
  })

  it("a true reader takes the inline structure a false writer cached, a false reader does not", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/structure")) return jsonResponse({ viewSkel: { other: { type: "str" } } })
      return jsonResponse({ skellist: [{ key: "c1" }], cursor: "", orders: [], structure: { name: { type: "str" } } })
    })
    vi.stubGlobal("fetch", fetchMock)
    await useListFetch("items", { ...opts, structure: false }).execute()
    fetchMock.mockClear()

    const trueReader = useListFetch("items", { ...opts, structure: true })
    await trueReader.execute()
    const falseReader = useListFetch("items", { ...opts, structure: false })
    await falseReader.execute()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(trueReader.data.value).toEqual([{ key: "c1" }])
    expect(trueReader.structure.value).toEqual({ name: { type: "str" } })
    expect(falseReader.structure.value).toEqual({})
  })

  it("a superseded hit does not end the loading state of the newer run", async () => {
    await setCached(`${BASE}/json/items/list?tenant=a`, listEnvelope([{ key: "a1" }]))
    const heldB = deferred()
    const fetchMock = vi.fn().mockImplementation(() => heldB.promise)
    vi.stubGlobal("fetch", fetchMock)
    const list = useListFetch("items", { ...opts, structure: false, params: { tenant: "a" } })
    let restarted
    watch(list.data, (value) => {
      if (value[0]?.key === "a1") restarted = list.filter({ tenant: "b" })
    })

    await list.execute()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(list.isFetching.value).toBe(true)
    expect(list.complete.value).toBe(false)

    heldB.resolve(jsonResponse({ skellist: [{ key: "b1" }], cursor: "", orders: [] }))
    await restarted
    expect(list.isFetching.value).toBe(false)
    expect(list.data.value).toEqual([{ key: "b1" }])
  })
})

describe("paging belongs to the run it started in", () => {
  const listUrls = (fetchMock) =>
    fetchMock.mock.calls.map(([u]) => new URL(u)).filter((u) => u.pathname.endsWith("/list"))

  function heldNextServer({ restartCursor }) {
    const held = deferred()
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      const query = new URL(url).searchParams
      if (query.get("cursor") === "c1") return held.promise
      const tenant = query.get("tenant")
      return jsonResponse({ skellist: [{ key: `${tenant}1` }], cursor: tenant === "a" ? "c1" : restartCursor })
    })
    return { fetchMock, held }
  }

  it("a next() superseded by filter() keeps the cursor of the newer list", async () => {
    const { fetchMock, held } = heldNextServer({ restartCursor: "c1" })
    vi.stubGlobal("fetch", fetchMock)
    const list = useListFetch("items", { immediate: false, structure: false, params: { tenant: "a" } })
    await list.execute()

    const advancing = list.next()
    await list.filter({ tenant: "b" })
    held.resolve(jsonResponse({ skellist: [{ key: "a2" }], cursor: "c2" }))
    await advancing

    expect(list.data.value).toEqual([{ key: "b1" }])
    expect(list.cursor.value).toBe("c1")
    expect(list.complete.value).toBe(false)
  })

  it("next(pages) stops when the list restarts meanwhile", async () => {
    const { fetchMock, held } = heldNextServer({ restartCursor: "bc" })
    vi.stubGlobal("fetch", fetchMock)
    const list = useListFetch("items", { immediate: false, structure: false, params: { tenant: "a" } })
    await list.execute()

    const advancing = list.next(3)
    await list.filter({ tenant: "b" })
    held.resolve(jsonResponse({ skellist: [{ key: "a2" }], cursor: "c2" }))
    await advancing

    expect(listUrls(fetchMock).filter((u) => u.searchParams.get("cursor") === "bc")).toHaveLength(0)
    expect(list.data.value).toEqual([{ key: "b1" }])
    expect(list.cursor.value).toBe("bc")
  })

  it("two next() calls at once load two pages one after the other", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      const page = Number((new URL(url).searchParams.get("cursor") ?? "c0").slice(1)) + 1
      return jsonResponse({ skellist: [{ key: `e${page}` }], cursor: `c${page}` })
    })
    vi.stubGlobal("fetch", fetchMock)
    const list = useListFetch("items", { immediate: false, structure: false })
    await list.execute()

    await Promise.all([list.next(), list.next()])

    expect(list.data.value.map((e) => e.key)).toEqual(["e1", "e2", "e3"])
    expect(list.cursor.value).toBe("c3")
  })

  it.each(["next", "nextAll"])("tree %s() stops when the tree restarts meanwhile", async (method) => {
    const held = deferred()
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      const query = new URL(url).searchParams
      const parent = query.get("parententry")
      if (query.get("skelType") === "node") {
        if (query.get("cursor")) return held.promise
        return jsonResponse({ skellist: [{ key: `n-${parent}` }], cursor: "n1" })
      }
      if (query.get("cursor")) return jsonResponse({ skellist: [{ key: `l2-${parent}` }], cursor: "" })
      return jsonResponse({ skellist: [{ key: `l-${parent}` }], cursor: "l1" })
    })
    vi.stubGlobal("fetch", fetchMock)
    const tree = useTreeFetch("files", { parententry: "p1", immediate: false, structure: false })
    await tree.execute()

    const loading = tree[method]()
    await tree.open("p2")
    held.resolve(jsonResponse({ skellist: [{ key: "n-old" }], cursor: "" }))
    await loading

    const leafPages = listUrls(fetchMock).filter((u) => u.searchParams.get("skelType") === "leaf")
    expect(leafPages.filter((u) => u.searchParams.get("cursor"))).toHaveLength(0)
    expect(tree.data.value.map((e) => e.key)).toEqual(["n-p2", "l-p2"])
    expect(tree.nodes.cursor.value).toBe("n1")
  })

  it("tree nextAll() goes on after an empty page with a new cursor", async () => {
    const nodePages = { "": [["n1"], "a"], a: [[], "b"], b: [["n2"], ""] }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        const query = new URL(url).searchParams
        if (query.get("skelType") === "leaf") return jsonResponse({ skellist: [], cursor: "" })
        const [keys, cursor] = nodePages[query.get("cursor") ?? ""]
        return jsonResponse({ skellist: keys.map((key) => ({ key })), cursor })
      })
    )
    const tree = useTreeFetch("files", { immediate: false, structure: false })
    await tree.execute()

    await tree.nextAll()

    expect(tree.data.value.map((e) => e.key)).toEqual(["n1", "n2"])
    expect(tree.complete.value).toBe(true)
  })
})

describe("params given as a query string or URLSearchParams", () => {
  const listQueries = (fetchMock) =>
    fetchMock.mock.calls
      .map(([u]) => new URL(u))
      .filter((u) => u.pathname.endsWith("/list"))
      .map((u) => u.searchParams)

  function emptyServer() {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ skellist: [], cursor: "" }))
    vi.stubGlobal("fetch", fetchMock)
    return fetchMock
  }

  it("useListFetchAll keeps a limit and the other keys of a query string", async () => {
    const fetchMock = emptyServer()
    const list = useListFetchAll("items", { immediate: false, structure: false, params: "tenant=a&limit=10" })
    await list.execute()

    const [query] = listQueries(fetchMock)
    expect(query.getAll("limit")).toEqual(["10"])
    expect(query.get("tenant")).toBe("a")
    expect(list.params.value).toEqual({ tenant: "a", limit: "10" })
  })

  it("useListFetch keeps repeated keys of URLSearchParams, filter() takes a string", async () => {
    const fetchMock = emptyServer()
    const params = new URLSearchParams([
      ["tag", "x"],
      ["tag", "y"],
      ["limit", "5"],
    ])
    const list = useListFetch("items", { immediate: false, structure: false, params })
    await list.execute()
    await list.filter("tenant=c")

    const [first, second] = listQueries(fetchMock)
    expect(first.getAll("tag")).toEqual(["x", "y"])
    expect(first.getAll("limit")).toEqual(["5"])
    expect([...second.keys()]).toEqual(["tenant"])
    expect(list.params.value).toEqual({ tenant: "c" })
  })

  it("useTreeFetch takes a query string in params and filter()", async () => {
    const fetchMock = emptyServer()
    const tree = useTreeFetch("files", { immediate: false, structure: false, params: "orderby=name" })
    await tree.execute()
    await tree.filter("orderby=size")

    const queries = listQueries(fetchMock)
    expect(queries.map((q) => [q.get("skelType"), q.get("orderby"), [...q.keys()].length])).toEqual([
      ["node", "name", 2],
      ["leaf", "name", 2],
      ["node", "size", 2],
      ["leaf", "size", 2],
    ])
  })
})

describe("an error belongs to the run it happened in", () => {
  it("a superseded run that fails after the newer one keeps the newer error", async () => {
    const runs = [deferred(), deferred()]
    const fetchMock = vi.fn().mockImplementation(() => runs[fetchMock.mock.calls.length - 1].promise)
    vi.stubGlobal("fetch", fetchMock)
    const list = useListFetch("items", { immediate: false, structure: false, messages: false })

    const first = list.execute().catch(() => {})
    const second = list.execute()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    // the newer request fails first, the aborted older one right after
    runs[1].reject(new TypeError("Failed to fetch"))
    runs[0].reject(new DOMException("aborted", "AbortError"))
    await expect(second).rejects.toBeInstanceOf(HTTPError)
    await first

    expect(list.error.value).toBeInstanceOf(HTTPError)
    expect(list.isFinished.value).toBe(true)
  })
})

describe("createControllerFetch — cache hits", () => {
  const viewUrl = `${BASE}/json/items/view?key=k1`

  it("a superseded hit does not end the loading state of the newer run", async () => {
    await setCached(viewUrl, { version: 2, action: "view", status: "success", data: { key: "k1", v: "old" } })
    const held = deferred()
    const fetchMock = vi.fn().mockImplementation(() => held.promise)
    vi.stubGlobal("fetch", fetchMock)
    const view = useViewFetch("items", "/", { key: "k1" }, { cached: true, ttl: 3600, immediate: false })

    // a finished request resolves only once isFinished: awaiting `first` here
    // would wait for the second run
    const first = view.execute()
    // IndexedDB runs these in order: the first lookup hits, the second misses
    const cleared = clearCache()
    const second = view.execute()
    await cleared
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(view.isFetching.value).toBe(true)

    held.resolve(jsonResponse({ action: "view", values: { key: "k1", v: "new" } }))
    await Promise.all([first, second])
    expect(view.isFetching.value).toBe(false)
    expect(view.data.value.data).toEqual({ key: "k1", v: "new" })
  })

  it("a hit is in data once the run is finished, and is not written back", async () => {
    await setCached(viewUrl, { version: 2, action: "view", status: "success", data: { key: "k1" } })
    vi.stubGlobal("fetch", vi.fn())
    const putSpy = vi.spyOn(IDBObjectStore.prototype, "put")
    const view = useViewFetch("items", "/", { key: "k1" }, { cached: true, ttl: 3600, immediate: false })

    await view.execute()

    expect(view.isFinished.value).toBe(true)
    expect(view.data.value.data).toEqual({ key: "k1" })
    expect(fetch).not.toHaveBeenCalled()
    expect(putSpy).not.toHaveBeenCalled()
  })
})

describe("a failing cache lookup counts as a miss", () => {
  beforeEach(() => {
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(() => {
      throw new Error("IndexedDB broken")
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  it("useListFetch loads from the server and finishes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => jsonResponse({ skellist: [{ key: "n1" }], cursor: "", orders: [] }))
    )
    const list = useListFetch("items", { immediate: false, cached: true, ttl: 3600, structure: false })

    await list.execute()

    expect(list.data.value).toEqual([{ key: "n1" }])
    expect(list.isFetching.value).toBe(false)
    expect(list.error.value).toBeNull()
  })

  it("useViewFetch loads from the server and finishes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => jsonResponse({ action: "view", values: { key: "k1" } }))
    )
    const view = useViewFetch("items", "/", { key: "k1" }, { cached: true, ttl: 3600, immediate: false })

    await view.execute()

    expect(view.data.value.data).toEqual({ key: "k1" })
    expect(view.isFetching.value).toBe(false)
    expect(view.error.value).toBeNull()
  })
})

// ─── the account of the document ──────────────────────────────────────────────
// The pinned account is module state: request layer and account module are loaded afresh per test.

describe("account of the document", () => {
  let request
  let account

  const refused = (marker = "mismatch") => {
    const res = jsonResponse({}, 412)
    res.headers = { get: (k) => (k.toLowerCase() === "x-viur-account" ? marker : null) }
    return res
  }
  // the headers of the call to `part`, as fetch reads them (names are case-insensitive)
  const sent = (fetchMock, part) => new Headers(callTo(fetchMock, part)[1].headers)
  const callTo = (fetchMock, part) => fetchMock.mock.calls.find(([u]) => String(u).includes(part))

  beforeEach(async () => {
    vi.resetModules()
    account = await import("../../src/request/account.js")
    request = await import("../../src/request/request.js")
    globalThis.indexedDB = new IDBFactory()
    await request.resetState()
  })

  it("a secure POST carries the pinned account; GET and skey requests do not", async () => {
    account.pinPageAccount("a")
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk"])
      return jsonResponse({ action: "editSuccess", values: {} })
    })
    vi.stubGlobal("fetch", fetchMock)

    await request.useEditFetch("items", "/", {}, { immediate: false }).execute()
    await request.useViewFetch("items", "/", { key: "k" }, { immediate: false }).execute()

    expect(sent(fetchMock, "/items/edit").get("X-VIUR-ACCOUNT")).toBe("a")
    expect(sent(fetchMock, "/items/view").has("X-VIUR-ACCOUNT")).toBe(false)
    expect(sent(fetchMock, "/skey").has("X-VIUR-ACCOUNT")).toBe(false)
    // the other headers survive the detour through Headers
    expect(sent(fetchMock, "/items/edit").get("Accept")).toBe("application/json")
  })

  it("a refused POST reaches the mismatch handler and still rejects with HTTPError", async () => {
    account.pinPageAccount("a")
    const handler = vi.fn()
    account.onAccountMismatch(handler)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => (url.includes("/skey") ? jsonResponse(["sk"]) : refused()))
    )

    const result = request.useEditFetch("items", "/", {}, { immediate: false })
    await expect(result.execute()).rejects.toBeInstanceOf(account.AccountMismatchError)
    expect(result.error.value).toBeInstanceOf(request.HTTPError)
    expect(handler).toHaveBeenCalledExactlyOnceWith("refused", expect.objectContaining({ status: 412 }))
  })

  it("a 412 without the marker does not reach the handler", async () => {
    const handler = vi.fn()
    account.onAccountMismatch(handler)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => (url.includes("/skey") ? jsonResponse(["sk"]) : refused("required")))
    )

    await expect(request.useEditFetch("items", "/", {}, { immediate: false }).execute()).rejects.toThrow()
    expect(handler).not.toHaveBeenCalled()
  })

  it("a stale response of an earlier call is not classified again after a network error", async () => {
    account.pinPageAccount("a")
    const handler = vi.fn()
    account.onAccountMismatch(handler)
    let calls = 0
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk1", "sk2"])
        if (++calls === 1) return refused()
        throw new TypeError("network down")
      })
    )

    const result = request.useEditFetch("items", "/", {}, { immediate: false })
    await expect(result.execute()).rejects.toBeInstanceOf(account.AccountMismatchError)
    await expect(result.execute()).rejects.toBeInstanceOf(request.HTTPError)
    expect(result.error.value).not.toBeInstanceOf(account.AccountMismatchError)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("keeps every header of a Headers object passed to a request", async () => {
    account.pinPageAccount("a")
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("/skey")) return jsonResponse(["sk"])
      return jsonResponse({ action: "editSuccess", values: {} })
    })
    vi.stubGlobal("fetch", fetchMock)
    const headers = new Headers({ "X-Custom": "one", "X-Other": "two", "x-viur-account": "zzz" })

    await request.useEditFetch("items", "/", {}, { immediate: false, headers }).execute()

    const sentHeaders = sent(fetchMock, "/items/edit")
    expect(sentHeaders.get("X-Custom")).toBe("one")
    expect(sentHeaders.get("X-Other")).toBe("two")
    expect(sentHeaders.get("X-VIUR-ACCOUNT")).toBe("a")
  })

  it("resetState keeps the pinned account", async () => {
    account.pinPageAccount("a")
    await request.resetState()
    expect(account.pageAccount()).toBe("a")
  })

  describe("uploadFile", () => {
    const uploadUrl = "https://storage.example.com/upload"
    function uploadFetch({ failAt = null } = {}) {
      const fetchMock = vi.fn().mockImplementation(async (url) => {
        if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3", "sk4"])
        if (url.includes("/getUploadURL"))
          return failAt === "getUploadURL" ? refused() : jsonResponse({ values: { uploadUrl, uploadKey: "k" } })
        if (url.includes("/file/add"))
          return failAt === "add" ? refused() : jsonResponse({ action: "addSuccess", values: {} })
        return { ok: true, status: 200, json: () => Promise.resolve(null) }
      })
      vi.stubGlobal("fetch", fetchMock)
      return fetchMock
    }

    it("names the account on getUploadURL and file/add, not on the storage upload", async () => {
      account.pinPageAccount("a")
      const fetchMock = uploadFetch()
      await request.uploadFile(new File(["x"], "x.txt"))

      expect(sent(fetchMock, "/getUploadURL").get("X-VIUR-ACCOUNT")).toBe("a")
      expect(sent(fetchMock, "/file/add").get("X-VIUR-ACCOUNT")).toBe("a")
      expect(callTo(fetchMock, uploadUrl)[1].headers).toBeUndefined()
    })

    it.each([["getUploadURL"], ["add"]])("reports a refusal of %s and throws AccountMismatchError", async (failAt) => {
      account.pinPageAccount("a")
      const handler = vi.fn()
      account.onAccountMismatch(handler)
      uploadFetch({ failAt })

      const upload = request.uploadFile(new File(["x"], "x.txt"))
      await expect(upload).rejects.toBeInstanceOf(account.AccountMismatchError)
      await expect(upload).rejects.toBeInstanceOf(request.HTTPError)
      expect(handler).toHaveBeenCalledExactlyOnceWith("refused", expect.objectContaining({ status: 412 }))
    })
  })
})
