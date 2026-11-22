import { describe, it, expect, beforeEach, vi } from "vitest"

// The pinned account lives in module state: every test imports the module afresh.
async function load() {
  vi.resetModules()
  return import("../../src/request/account.js")
}

function response(status, marker) {
  return { status, headers: new Headers(marker ? { "X-VIUR-ACCOUNT": marker } : {}) }
}

let account
beforeEach(async () => {
  account = await load()
})

describe("page account", () => {
  it("pins the first account and never replaces it", () => {
    expect(account.pageAccount()).toBeNull()
    expect(account.pinPageAccount("a")).toBe("a")
    expect(account.pinPageAccount("b")).toBe("a")
    expect(account.pageAccount()).toBe("a")
  })

  it("does not pin an empty key", () => {
    expect(account.pinPageAccount(undefined)).toBeNull()
    expect(account.pinPageAccount("")).toBeNull()
    expect(account.pageAccount()).toBeNull()
  })
})

describe("setAccountHeader", () => {
  it("sets the header on POSTs, not on GET or HEAD", () => {
    account.pinPageAccount("a")
    const post = new Headers()
    expect(account.setAccountHeader(post, "POST")).toBe(true)
    expect(post.get("X-VIUR-ACCOUNT")).toBe("a")
    for (const method of ["GET", "HEAD", "get"]) {
      const headers = new Headers()
      expect(account.setAccountHeader(headers, method)).toBe(false)
      expect(headers.has("X-VIUR-ACCOUNT")).toBe(false)
    }
  })

  it("sets nothing before an account is pinned", () => {
    const headers = new Headers()
    expect(account.setAccountHeader(headers, "POST")).toBe(false)
    expect(headers.has("X-VIUR-ACCOUNT")).toBe(false)
  })

  it("replaces a header a caller passed in another spelling instead of doubling it", () => {
    account.pinPageAccount("a")
    const headers = new Headers({ "x-viur-account": "zzz" })
    account.setAccountHeader(headers, "POST")
    expect(headers.get("X-VIUR-ACCOUNT")).toBe("a") // one value, not "zzz, a"
  })

  it("percent-encodes a key that is no object id", () => {
    account.pinPageAccount("müller/1 x")
    const headers = new Headers()
    account.setAccountHeader(headers, "POST")
    expect(headers.get("X-VIUR-ACCOUNT")).toBe("m%C3%BCller%2F1%20x")
  })
})

describe("isAccountMismatch", () => {
  it("recognises a refusal by status and marker together", () => {
    expect(account.isAccountMismatch(response(412, "mismatch"))).toBe(true)
    expect(account.isAccountMismatch(response(412))).toBe(false)
    expect(account.isAccountMismatch(response(200, "mismatch"))).toBe(false)
    expect(account.isAccountMismatch(response(412, "required"))).toBe(false)
    expect(account.isAccountMismatch(null)).toBe(false)
  })
})

describe("onAccountMismatch", () => {
  it("reports to the last registered handler only", () => {
    const first = vi.fn()
    const second = vi.fn()
    account.onAccountMismatch(first)
    account.onAccountMismatch(second)
    account.reportAccountMismatch("refused", { status: 412 })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledExactlyOnceWith("refused", { status: 412 })
  })

  it("is a no-op without a handler", () => {
    expect(() => account.reportAccountMismatch("identity", {})).not.toThrow()
  })
})

describe("AccountMismatchError", () => {
  it("is an Error that carries the refused response", () => {
    const res = response(412, "mismatch")
    const error = new account.AccountMismatchError("refused", res)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe("AccountMismatchError")
    expect(error.response).toBe(res)
  })
})
