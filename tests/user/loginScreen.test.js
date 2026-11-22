import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { createApp, defineComponent, h } from "vue"
import { createPinia, setActivePinia } from "pinia"
import { resetState } from "../../src/request/request.js"

// Only the start of the login is of interest here: which branch the screen
// renders after GET /user/login. The multistep form is stubbed.
// A test can make the stub succeed (button) or answer a classic step (sendData) with `formAnswer.body`.
const formAnswer = vi.hoisted(() => ({ body: null }))
vi.mock("../../src/forms/ViForm.vue", () => ({
  default: defineComponent({
    name: "ViForm",
    emits: ["success"],
    setup(_props, { emit, expose }) {
      expose({ sendData: async () => ({ data: { value: formAnswer.body } }) })
      return () =>
        h("div", { class: "viform-stub" }, [
          h("button", { class: "viform-succeed", onClick: () => emit("success", formAnswer.body) }),
        ])
    },
  }),
}))
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock("vue-router", () => ({ useRouter: () => undefined }))

const { default: LoginScreen } = await import("../../src/user/LoginScreen.vue")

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

// a v2 answer without the classic provider choice: the multistep form takes over
const V2_LOGIN = { version: 2, action: "login", status: "init", structure: {}, data: {}, errors: [] }

/** fetch stub: no session, no config; `/user/login` answers with `loginResponse()`. */
function stubFetch(loginResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async (url) => {
      if (String(url).includes("/user/login")) return loginResponse()
      return jsonResponse({}, 401)
    })
  )
}

let app = null
let el = null

function mountScreen() {
  const pinia = createPinia()
  setActivePinia(pinia)
  el = document.createElement("div")
  document.body.appendChild(el)
  app = createApp(LoginScreen, { googleClientId: false })
  app.use(pinia)
  app.mount(el)
  return el
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  globalThis.IDBKeyRange = IDBKeyRange
  await resetState()
})

afterEach(() => {
  app?.unmount()
  el?.remove()
  vi.unstubAllGlobals()
})

describe("LoginScreen start", () => {
  it("shows an error instead of an empty form when /user/login fails", async () => {
    stubFetch(() => jsonResponse({}, 403))
    const root = mountScreen()

    await vi.waitFor(() => expect(root.textContent).toContain("login.unavailable"))
    expect(root.querySelector(".viform-stub")).toBeNull()
  })

  it("loads the login again on retry", async () => {
    let fail = true
    stubFetch(() => (fail ? jsonResponse({}, 403) : jsonResponse(V2_LOGIN)))
    const root = mountScreen()
    await vi.waitFor(() => expect(root.querySelector(".viur-login__retry")).not.toBeNull())

    fail = false
    root.querySelector(".viur-login__retry").dispatchEvent(new Event("click"))

    await vi.waitFor(() => expect(root.querySelector(".viform-stub")).not.toBeNull())
    expect(root.textContent).not.toContain("login.unavailable")
  })

  it("hands a v2 answer without provider choice to the multistep form", async () => {
    stubFetch(() => jsonResponse(V2_LOGIN))
    const root = mountScreen()

    await vi.waitFor(() => expect(root.querySelector(".viform-stub")).not.toBeNull())
    expect(root.textContent).not.toContain("login.unavailable")
  })
})

// The account of the login answer is the account of the document - whatever view/self says afterwards.
describe("LoginScreen pins the account of the login answer", () => {
  const CHOOSER = {
    action: "select_authentication_provider",
    values: {},
    structure: { provider: { type: "select", values: { "/json/user/auth_userpassword/login": "Password" } } },
    errors: [],
  }
  const STEP = { action: "edit", values: {}, structure: {}, errors: [] }
  const selfAs = (key) => jsonResponse({ version: 2, action: "view", status: "success", data: { key }, errors: [] })

  /** Everything afresh: the pinned account is module state. */
  async function mountFresh(loginResponse) {
    vi.resetModules()
    const vue = await import("vue")
    const pinia = await import("pinia")
    const account = await import("../../src/request/account.js")
    const { default: Screen } = await import("../../src/user/LoginScreen.vue")
    let loggedIn = false
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url) => {
        url = String(url)
        if (url.includes("/skey")) return jsonResponse(["sk1", "sk2"])
        if (url.includes("/user/view/self")) return loggedIn ? selfAs("b") : jsonResponse({}, 401)
        if (url.includes("/auth_userpassword/login")) return jsonResponse(STEP)
        if (url.includes("/user/login")) return loginResponse()
        return jsonResponse({}, 404)
      })
    )
    const handler = vi.fn()
    account.onAccountMismatch(handler)
    const instance = pinia.createPinia()
    pinia.setActivePinia(instance)
    el = document.createElement("div")
    document.body.appendChild(el)
    app = vue.createApp(Screen, { googleClientId: false })
    app.use(instance)
    app.mount(el)
    return {
      account,
      handler,
      root: el,
      login: () => (loggedIn = true),
      store: (await import("../../src/user/store.js")).useUserStore(),
    }
  }

  it("pins the account of the form answer before the first await, so a parallel view/self cannot pin another", async () => {
    const { account, handler, root, login, store } = await mountFresh(() => jsonResponse(V2_LOGIN))
    await vi.waitFor(() => expect(root.querySelector(".viform-succeed")).not.toBeNull())
    formAnswer.body = { version: 2, action: "login", status: "success", data: { key: "a" } }
    login()
    root.querySelector(".viform-succeed").dispatchEvent(new Event("click"))
    // nothing has been awaited yet: the window between the login answer and the pin is closed
    expect(account.pageAccount()).toBe("a")

    await store.fetchSelf() // another caller asks view/self (answers "b") without knowing the login
    // both view/self calls report; the second one belongs to the end of onFormSuccess, wait for the whole chain
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(root.querySelector(".viform-succeed")).toBeNull())
    expect(account.pageAccount()).toBe("a")
    expect(handler).toHaveBeenCalledWith("identity", expect.objectContaining({ key: "b" }))
  })

  it.each([
    [
      "form",
      () => jsonResponse(V2_LOGIN),
      ".viform-succeed",
      { version: 2, action: "login", status: "success", data: { key: "a" } },
    ],
    [
      "classic chain",
      () => jsonResponse(CHOOSER),
      ".viur-login wa-button[variant=brand]",
      { action: "login_success", data: { key: "a" }, errors: [] },
    ],
  ])("through the %s", async (_way, loginResponse, trigger, answer) => {
    const { account, handler, root, login, store } = await mountFresh(loginResponse)
    await vi.waitFor(() => expect(root.querySelector(trigger)).not.toBeNull())
    formAnswer.body = answer
    login()
    root.querySelector(trigger).dispatchEvent(new Event("click"))

    await vi.waitFor(() => expect(store.state.user?.key).toBe("b"))
    expect(account.pageAccount()).toBe("a")
    expect(handler).toHaveBeenCalledExactlyOnceWith("identity", expect.objectContaining({ key: "b" }))
  })
})
