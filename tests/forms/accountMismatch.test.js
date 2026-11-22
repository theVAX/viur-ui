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

async function mountForm(marker) {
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
        layout: vue.defineComponent({ setup: () => () => null }), // no bone widgets, they need Pinia
      }),
  })
  app.config.globalProperties.$t = (key) => key
  app.mount(document.createElement("div"))
  return { account, handler, form }
}

function stubRefusal(marker) {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementation(async (url) => (url.includes("/skey") ? jsonResponse(["sk"]) : jsonResponse({}, 412, marker)))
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
})
