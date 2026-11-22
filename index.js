// Request
export {
  useListFetch,
  useListFetchAll,
  useViewFetch,
  useAddFetch,
  useEditFetch,
  useDeleteFetch,
  useCloneFetch,
  usePreviewFetch,
  useMoveFetch,
  useListRootNodesFetch,
  useTreeFetch,
  useStructureFetch,
  uploadFile,
  downloadUrlFor,
  serveUrlFor,
  skelDataToFormData,
  normalizeEnvelope,
  normalizeStructure,
  resetState,
  HTTPError,
  createControllerFetch,
  useConfigStore,
  canAccessAdminConfig,
  buildModuleTree,
  flattenModuleTree,
  findModule,
  visibleModuleTree,
  hasModuleAccess,
  handlerType,
  useMessageStore,
  getMessageStore,
  notify,
} from "./src/request/index.js"

// The account this document was loaded for (X-VIUR-ACCOUNT)
export {
  ACCOUNT_HEADER,
  ACCOUNT_MISMATCH,
  ACCOUNT_REQUIRED,
  pinPageAccount,
  pageAccount,
  setAccountHeader,
  isAccountMismatch,
  isAccountRefusal,
  onAccountMismatch,
  AccountMismatchError,
} from "./src/request/account.js"

// Theme (brand color from the configuration)
export { useColorStore, hexToHsl, BRAND_LIGHTNESS } from "./src/theme/colorStore.js"

// Translations (components of this package; merge into the app's vue-i18n instance —
// vue-i18n is required, the components translate with t() without fallbacks)
export { default as deTranslations } from "./src/translations/de.js"
export { default as enTranslations } from "./src/translations/en.js"

// Display of bone values
export { default as boneLogic } from "./src/forms/bones/view/boneLogic.js"

// Safe HTML rendering (DOMPurify): v-safe-html directive + sanitizeHtml()
export { default as safeHtml, sanitizeHtml, vSafeHtml } from "./src/vite/safeHtml.js"
