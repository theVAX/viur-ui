// The account this document was loaded for. A page belongs to one account; when the session behind it changes
// (another tab logs in as someone else), a POST of this page must not run under the new account. The request layer
// names the account on every POST, the server refuses a mismatch (412 + marker), and the app decides what to do.

export const ACCOUNT_HEADER = "X-VIUR-ACCOUNT"
export const ACCOUNT_MISMATCH = "mismatch"

let _account = null
let _handler = null

/** Pin the account this document was loaded for. The first key wins; later calls never replace it.
 *  @param {string|null|undefined} key
 *  @returns {string|null} the pinned key */
export function pinPageAccount(key) {
  if (_account === null && key) _account = String(key)
  return _account
}

/** @returns {string|null} */
export function pageAccount() {
  return _account
}

/** Put the pinned account on the headers of a POST. A key is any non-empty string, so it travels percent-encoded.
 *  `Headers.set()` replaces any other spelling of the header instead of adding a second value.
 *  @param {Headers} headers
 *  @param {string} method
 *  @returns {boolean} whether the header was set */
export function setAccountHeader(headers, method) {
  if (_account === null || ["GET", "HEAD"].includes(method.toUpperCase())) return false
  headers.set(ACCOUNT_HEADER, encodeURIComponent(_account))
  return true
}

/** Did the server refuse this response because the session belongs to another account now?
 *  @param {{ status?: number, headers?: Headers }|null|undefined} response */
export function isAccountMismatch(response) {
  return response?.status === 412 && response.headers?.get?.(ACCOUNT_HEADER) === ACCOUNT_MISMATCH
}

/** The one place the app learns that this document no longer matches the session: a refused POST of viur-ui
 *  (`"refused"`, detail is the response), or `view/self` naming another account than the pinned one (`"identity"`,
 *  detail is the user). One handler; the last registration wins. viur-ui does not react itself (no reload).
 *  @param {(reason: "refused"|"identity", detail: unknown) => void} handler */
export function onAccountMismatch(handler) {
  _handler = handler
}

/** Called by the request layer and the user store; a no-op without a handler.
 *  @param {"refused"|"identity"} reason @param {unknown} detail */
export function reportAccountMismatch(reason, detail) {
  _handler?.(reason, detail)
}

/** Thrown by `uploadFile` and `logout` when the server refused the request with the account marker. */
export class AccountMismatchError extends Error {
  /** @param {string} message @param {Response|null} [response] */
  constructor(message, response = null) {
    super(message)
    this.name = "AccountMismatchError"
    this.response = response
  }
}
