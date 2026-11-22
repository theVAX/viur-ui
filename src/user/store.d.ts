/**
 * Values of the UserSkel as the backend delivers them. Only the fields the
 * store itself relies on are named — the rest stays open because the skel
 * is extended per project.
 */
export interface UserSkelValues {
  key?: string
  name?: string
  firstname?: string
  lastname?: string
  access?: string[]
  status?: number | string
  [field: string]: unknown
}

export type UserStatus = "unknown" | "loading" | "authenticated" | "anonymous"

export interface UserStoreState {
  /** Logged-in user or null. */
  user: UserSkelValues | null
  status: UserStatus
  /** Renderer for the requests (default: VITE_DEFAULT_RENDERER or "json"). */
  renderer: string
  googleClientId: string | null
}

/**
 * The store as returned by `useUserStore()`. The getters appear as values
 * because Pinia unwraps the refs of a setup store on the store object.
 */
export interface UserStore {
  state: UserStoreState
  isLoggedIn: boolean
  /** Access rights of the user (empty if nobody is logged in). */
  access: string[]
  isRoot: boolean
  isAdmin: boolean
  /** Root always counts as authorized. */
  hasAccess: (right: string) => boolean
  /** Short form of the name for UIs, "-" without a user. */
  shortName: string
  configure: (options?: { renderer?: string; googleClientId?: string | null }) => void
  /**
   * Load the session. Yields null if nobody is logged in (401). After a login pass `expect`, the key of the
   * account the login answer named: it is the account of this document, `view/self` naming another one is
   * reported through `onAccountMismatch` ("identity").
   */
  fetchSelf: (options?: { expect?: string | null }) => Promise<UserSkelValues | null>
  /**
   * Leaves the session as it is and throws when the server refused for the account: `AccountMismatchError` for
   * the marker `mismatch`, a plain `HTTPError` for `required` (the core did not run the logout).
   */
  logout: () => Promise<void>
  reset: () => void
  /**
   * Classic chain (viur-core 3.9): render a step via GET — an endpoint
   * below `user` (default "login") or a server URL. Returns the
   * normalized response; throws on a transport error.
   */
  loadLoginStep: (target?: string) => Promise<Record<string, any>>
  /** Choose a primary provider without a widget of its own; `next_url` is its first step. */
  selectAuthenticationProvider: (provider: string) => Promise<Record<string, any>>
  /** Log in with a Google identity token; returns the normalized response. */
  loginWithGoogle: (token: string) => Promise<Record<string, any> | null>
}

export declare function useUserStore(): UserStore
