// The account this document was loaded for. A page belongs to one account; when the session behind it changes
// (another tab logs in as someone else), a POST of this page must not run under the new account. The request layer
// names the account on every POST, the server refuses a mismatch (412 + marker), and the app decides what to do.
//
// A page belongs to one account. After a login as another account in the same document viur-ui reports `identity`
// and the core refuses its POSTs; the app must load a new document. Before the first pin, POSTs go out without the
// header (unbound). The login answer must carry the account key in `data.key`.

import { HTTPError } from "./errors.js"

export const ACCOUNT_HEADER = "X-VIUR-ACCOUNT"
export const ACCOUNT_MISMATCH = "mismatch"
export const ACCOUNT_REQUIRED = "required"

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
  if (_account === null || method.toUpperCase() !== "POST") return false
  headers.set(ACCOUNT_HEADER, encodeURIComponent(_account))
  return true
}

/** Did the server refuse this response because the session belongs to another account now?
 *  @param {{ status?: number, headers?: Headers }|null|undefined} response */
export function isAccountMismatch(response) {
  return response?.status === 412 && response.headers?.get?.(ACCOUNT_HEADER) === ACCOUNT_MISMATCH
}

/** Any refusal of the account check: a mismatch, or `required` (the POST named no account at all, so the core
 *  did not run it). Both are a 412 with the marker header.
 *  @param {{ status?: number, headers?: Headers }|null|undefined} response */
export function isAccountRefusal(response) {
  return (
    response?.status === 412 && [ACCOUNT_MISMATCH, ACCOUNT_REQUIRED].includes(response.headers?.get?.(ACCOUNT_HEADER))
  )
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
  try {
    _handler?.(reason, detail)
  } catch (error) {
    // an app bug in the hook must not replace the request error nor change what the caller does with it
    console.error("[viur-ui] onAccountMismatch handler failed", error)
  }
}

/** Thrown (an `HTTPError`) wherever a request was refused with the account marker: controller fetches, forms,
 *  `uploadFile` and `logout`. */
export class AccountMismatchError extends HTTPError {
  /** @param {number} statusCode @param {string} statusText @param {string} [message] @param {Response|null} [response] */
  constructor(statusCode, statusText, message, response = null) {
    super(statusCode, statusText, message, response)
    this.name = "AccountMismatchError"
  }
}
