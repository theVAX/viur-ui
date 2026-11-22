import type { HTTPError } from "../../index"

export declare const ACCOUNT_HEADER: "X-VIUR-ACCOUNT"
export declare const ACCOUNT_MISMATCH: "mismatch"
export declare const ACCOUNT_REQUIRED: "required"

/** Pin the account this document was loaded for. The first key wins; later calls never replace it. */
export declare function pinPageAccount(key: string | null | undefined): string | null
export declare function pageAccount(): string | null
/** Put the pinned account (percent-encoded) on the headers of a POST. Returns whether the header was set. */
export declare function setAccountHeader(headers: Headers, method: string): boolean
/** Did the server refuse this response because the session belongs to another account now? (412 + marker) */
export declare function isAccountMismatch(response: Pick<Response, "status" | "headers"> | null | undefined): boolean

/** Any refusal of the account check: marker `mismatch` or `required`, with status 412. */
export declare function isAccountRefusal(response: Pick<Response, "status" | "headers"> | null | undefined): boolean

export type AccountMismatchReason = "refused" | "identity"
/** `"refused"`: detail is the refused response; `"identity"`: detail is the user `view/self` returned. */
export type AccountMismatchHandler = (reason: AccountMismatchReason, detail: unknown) => void
/** The one place the app learns that this document no longer matches the session. The last registration wins. */
export declare function onAccountMismatch(handler: AccountMismatchHandler): void
export declare function reportAccountMismatch(reason: AccountMismatchReason, detail: unknown): void

/** An `HTTPError` thrown wherever a request was refused with the account marker (controller fetches, forms,
 *  `uploadFile`, `logout`). */
export declare class AccountMismatchError extends HTTPError {
  constructor(statusCode: number, statusText: string, message?: string, response?: Response | null)
}
