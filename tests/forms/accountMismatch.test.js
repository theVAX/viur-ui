import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { createApp, defineComponent, h, ref } from "vue"

vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key) => key }) }))

// A form that is refused for the account of its document must hand the typed error to its caller and tell
// the app once; any other 412 stays an ordinary failed submit.

function jsonResponse(data, status = 200, marker = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: {
      get: (k) => (k === "content-type" ? "application/json" : k.toLowerCase() === "x-viur-account" ? marker : null),
    },
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
    clone() {
      return this
    },
  }
}

let app = null

async function mountForm(marker, props = {}, errorHandler = null) {
  stubRefusal(marker) // before the mount: the form may load on mount
  vi.resetModules()
  const account = await import("../../src/request/index.js")
  const vue = await import("vue")
  const { default: ViForm } = await import("../../src/forms/ViForm.vue")
  const handler = vi.fn()
  account.onAccountMismatch(handler)
  const form = vue.ref(null)
  app = vue.createApp({
    setup: () => () =>
      vue.h(ViForm, {
        ref: form,
        module: "scheme",
        action: "edit",
        structure: { name: { type: "str", visible: true, params: {} } },
        ...props,
        layout: vue.defineComponent({ setup: () => () => null }), // no bone widgets, they need Pinia
      }),
  })
  if (errorHandler) app.config.errorHandler = errorHandler
  app.config.globalProperties.$t = (key) => key
  const el = document.createElement("div")
  app.mount(el)
  return { account, handler, form, el }
}

function stubRefusal(marker) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async (url, opts) => {
      if (url.includes("/skey")) return jsonResponse(["sk"])
      // only the POST is refused; a multistep form loads its first step by GET on mount
      if ((opts?.method ?? "GET") === "GET")
        return jsonResponse({ version: 2, action: "edit", status: "init", data: {} })
      return jsonResponse({}, 412, marker)
    })
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
})
afterEach(() => {
  app?.unmount()
  vi.unstubAllGlobals()
})

describe("a form refused for the account of its document", () => {
  it("sendData and submitStep both reject with AccountMismatchError and tell the app once each", async () => {
    const { account, handler, form } = await mountForm("mismatch")

    await expect(form.value.sendData()).rejects.toBeInstanceOf(account.AccountMismatchError)
    expect(handler).toHaveBeenCalledTimes(1)
    await expect(form.value.submitStep()).rejects.toBeInstanceOf(account.AccountMismatchError)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it.each([["required"], [null]])("a 412 with marker %s is no mismatch", async (marker) => {
    const { account, handler, form } = await mountForm(marker)

    const error = await form.value.sendData().catch((e) => e)
    expect(error).toBeInstanceOf(account.HTTPError)
    expect(error).not.toBeInstanceOf(account.AccountMismatchError)
    await expect(form.value.submitStep()).resolves.toBeUndefined()
    expect(handler).not.toHaveBeenCalled()
  })

  it("the built-in next button swallows only this error: no unhandled error reaches Vue, the app is told once", async () => {
    const errorHandler = vi.fn()
    const { handler, el, form } = await mountForm("mismatch", { multistep: true }, errorHandler)
    await vi.waitFor(() => expect(form.value.state.loading).toBe(false)) // the first step has loaded
    const next = await vi.waitFor(() => {
      const button = el.querySelector(".viform-actions wa-button[variant=brand]")
      if (!button) throw new Error("no button yet")
      return button
    })
    handler.mockClear()

    next.dispatchEvent(new Event("click"))
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(errorHandler).not.toHaveBeenCalled()
  })
})
