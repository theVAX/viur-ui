import { describe, it, expect, beforeEach, vi } from "vitest"
import { IDBFactory, IDBKeyRange } from "fake-indexeddb"

// The account of the document: what the user store pins from the login answer and view/self, and what a
// refused logout does. The pinned account is module state, so store, request layer and account module are
// loaded afresh per test (and the request index is not mocked here, unlike in store.test.js). Two tabs are
// simulated by what the server answers.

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

const A = { key: "a", name: "ada@example.com", access: ["user-view"] }
const B = { ...A, key: "b" }

const envelope = (data, action = "view") => ({ version: 2, action, status: "success", data, errors: [] })

/** 412 as the core answers it: the marker travels in the response header. */
function refused(marker = "mismatch") {
  const res = jsonResponse({}, 412)
  res.headers = { get: (k) => (k.toLowerCase() === "x-viur-account" ? marker : null) }
  return res
}

/** Everything afresh; the handler is the app's `onAccountMismatch`. */
async function load() {
  vi.resetModules()
  const request = await import("../../src/request/index.js")
  const { createPinia, setActivePinia } = await import("pinia")
  const { useUserStore } = await import("../../src/user/store.js")
  setActivePinia(createPinia())
  const handler = vi.fn()
  request.onAccountMismatch(handler)
  return { request, handler, store: useUserStore() }
}

/** Server stub: `self` is what view/self answers, `login` what the Google login answers. */
function stubServer({ self, login, logout = () => jsonResponse(envelope({}, "logout")) }) {
  const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
    const method = (opts?.method || "GET").toUpperCase()
    if (url.includes("/skey")) return jsonResponse(["sk1", "sk2", "sk3"])
    if (url.includes("/user/view/self")) return self()
    if (url.includes("/auth_googleaccount/login") && method === "POST") return login()
    if (url.includes("/user/logout")) return logout()
    if (url.includes("/items/edit")) return jsonResponse(envelope({}, "edit"))
    return jsonResponse({}, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

/** The headers of the POST to items/edit, as fetch reads them (names are case-insensitive). */
const editHeaders = (fetchMock) => new Headers(fetchMock.mock.calls.find(([u]) => u.includes("/items/edit"))[1].headers)

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  globalThis.IDBKeyRange = IDBKeyRange
  vi.restoreAllMocks()
})

describe("account of the document", () => {
  it("a login pins the account it logged in as, even if view/self names another one by then", async () => {
    const { request, handler, store } = await load()
    const fetchMock = stubServer({
      self: () => jsonResponse(envelope(B)),
      login: () => jsonResponse(envelope(A, "login")),
    })
    await store.loginWithGoogle("id-token")

    expect(request.pageAccount()).toBe("a")
    expect(handler).toHaveBeenCalledExactlyOnceWith("identity", expect.objectContaining({ key: "b" }))
    expect(store.state.user.key).toBe("b")

    await request.useEditFetch("items", "/", {}, { immediate: false }).execute()
    expect(editHeaders(fetchMock).get("X-VIUR-ACCOUNT")).toBe("a")
  })

  it("a login pins the account of its answer, however the screen hands it over", async () => {
    // the form and the classic chain call fetchSelf({ expect }) with the key of their answer
    const { request, handler, store } = await load()
    stubServer({ self: () => jsonResponse(envelope(B)) })
    await store.fetchSelf({ expect: "a" })

    expect(request.pageAccount()).toBe("a")
    expect(handler).toHaveBeenCalledExactlyOnceWith("identity", expect.objectContaining({ key: "b" }))
    expect(store.state.user.key).toBe("b")
  })

  it("a cold start pins what view/self says and reports nothing", async () => {
    const { request, handler, store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)) })
    await store.fetchSelf()

    expect(request.pageAccount()).toBe("a")
    expect(handler).not.toHaveBeenCalled()
  })

  it("a later view/self naming another account keeps the pin and reports it once per call", async () => {
    const { request, handler, store } = await load()
    let answer = A
    stubServer({ self: () => jsonResponse(envelope(answer)) })
    await store.fetchSelf()
    answer = B
    await store.fetchSelf()

    expect(request.pageAccount()).toBe("a")
    expect(handler).toHaveBeenCalledTimes(1)
    expect(store.state.user.key).toBe("b")
  })

  it("a user without a key neither pins nor reports an identity mismatch", async () => {
    const { request, handler, store } = await load()
    stubServer({ self: () => jsonResponse(envelope({ name: "keyless" })) })
    await store.fetchSelf()

    expect(request.pageAccount()).toBeNull()
    expect(handler).not.toHaveBeenCalled()
    expect(store.state.user.name).toBe("keyless")
  })

  it("no POST of the request layer carries an account before one is pinned", async () => {
    const { request } = await load()
    const fetchMock = stubServer({ self: () => jsonResponse({}, 401) })
    await request.useEditFetch("items", "/", {}, { immediate: false }).execute()

    expect(request.pageAccount()).toBeNull()
    expect(editHeaders(fetchMock).has("X-VIUR-ACCOUNT")).toBe(false)
  })
})

describe("logout", () => {
  it("a refused logout does not look like a logout", async () => {
    const { request, handler, store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)), logout: () => refused() })
    await store.fetchSelf()
    await request.setCached("cached-key", { data: 1 }, [])

    await expect(store.logout()).rejects.toBeInstanceOf(request.AccountMismatchError)
    expect(store.state.user.key).toBe("a")
    expect(store.state.status).toBe("authenticated")
    expect(handler).toHaveBeenCalledExactlyOnceWith("refused", expect.objectContaining({ status: 412 }))
    expect(await request.getCached("cached-key", 0)).not.toBeNull() // the cache was not cleared
  })

  it("any other failed logout still clears the session locally", async () => {
    const { store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)), logout: () => jsonResponse({}, 500) })
    await store.fetchSelf()
    await store.logout()

    expect(store.state.user).toBeNull()
    expect(store.state.status).toBe("anonymous")
  })

  it("a logout the core did not run ('required') leaves the session as it is", async () => {
    const { request, handler, store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)), logout: () => refused("required") })
    await store.fetchSelf()

    await expect(store.logout()).rejects.toBeInstanceOf(request.HTTPError)
    expect(store.state.user.key).toBe("a")
    expect(store.state.status).toBe("authenticated")
    expect(handler).not.toHaveBeenCalled() // no mismatch, only a refusal
  })

  it("a 412 without any marker still clears the session locally", async () => {
    const { store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)), logout: () => jsonResponse({}, 412) })
    await store.fetchSelf()
    await store.logout()

    expect(store.state.status).toBe("anonymous")
  })

  it("a throwing hook neither replaces the error nor clears the session", async () => {
    const { request, store } = await load()
    vi.spyOn(console, "error").mockImplementation(() => null)
    request.onAccountMismatch(() => {
      throw new Error("app bug")
    })
    stubServer({ self: () => jsonResponse(envelope(A)), logout: () => refused() })
    await store.fetchSelf()

    await expect(store.logout()).rejects.toBeInstanceOf(request.AccountMismatchError)
    expect(store.state.user.key).toBe("a")
    expect(store.state.status).toBe("authenticated")
  })

  it("logout keeps the pinned account", async () => {
    const { request, store } = await load()
    stubServer({ self: () => jsonResponse(envelope(A)) })
    await store.fetchSelf()
    await store.logout()

    expect(store.state.user).toBeNull()
    expect(request.pageAccount()).toBe("a")
  })
})
