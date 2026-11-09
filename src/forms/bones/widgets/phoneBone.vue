<template>
  <wa-spinner v-if="state.loading"></wa-spinner>
  <div
    v-else
    class="wa-flank wa-gap-xs bone-widget-input-wrapper"
  >
    <wa-select
      :value="state.dialCode"
      :disabled="boneState.readonly"
      :data-user-invalid="boneState.errorMessages.length === 0 ? undefined : true"
      @change="handleSelect"
    >
      <wa-option
        v-for="country in state.countryInfo"
        :key="country.currentCode"
        :value="country.dialCode"
      >
        {{ country.emoji }}
      </wa-option>
    </wa-select>
    <wa-input
      ref="phoneBone"
      type="tel"
      :disabled="boneState.readonly"
      :value="Utils.unescape(state.value)"
      :required="
        boneState.bonestructure.required && !boneState.bonestructure.multiple && !boneState.bonestructure.languages
      "
      :placeholder="state.example"
      :hint="state.unreadable ? t('bones.phone.unreadable', { example: state.example }) : undefined"
      :data-user-invalid="boneState.errorMessages.length === 0 && !state.unreadable ? undefined : true"
      @change="changeEvent"
    ></wa-input>
  </div>
</template>

<script setup>
import { reactive, onMounted, inject, computed, watchEffect, ref } from "vue"
import { useTimeoutFn } from "@vueuse/core"
import { useI18n } from "vue-i18n"
import Utils from "../utils.js"
import jsonData from "../country_information.json"
import parsePhoneNumber from "libphonenumber-js/min"
import { AsYouType, getExampleNumber, validatePhoneNumberLength } from "libphonenumber-js/min"
import examples from "libphonenumber-js/mobile/examples"
/**
 * Phone number input field with country code selection.
 *
 * Renders a `<wa-select>` for the country code (flag emoji) and a
 * `<wa-input type="tel">` for the actual number. The number is formatted and
 * normalized via `libphonenumber-js` when the field is left. A number it cannot
 * validate stays as typed and the field is marked. The placeholder shows the
 * expected format (`boneState.params.placeholder`, else an example number of the
 * selected country). The default country code can be controlled via
 * `boneState.bonestructure.default_country_code` (default: `+49`).
 *
 * @displayName PhoneBone
 *
 * @cssClass bone-widget - Base class of all bone widgets (on the inner `<wa-input>`)
 * @cssClass bone-widget-phone - Identifies the bone type (on the inner `<wa-input>`, via wrapper class)
 */
defineOptions({
  inheritAttrs: false,
})
const props = defineProps({
  /** Bone name – passed as the first argument in every `change` event. */
  name: String,
  /** Current bone value as an international phone number, e.g. `"+49 89 12345678"`. */
  value: [Object, String, Number, Boolean, Array],
  /** Index in the multiple array; `undefined` for a single value. */
  index: Number,
  /** Language key for multilingual bones, e.g. `"de"`. */
  lang: String,
  /** Bone structure (currently not actively used). */
  bone: Object,
  /** Focuses the tel input element after 600 ms. */
  autofocus: Boolean,
})

const emit = defineEmits([
  /**
   * Fired on every value change and on mount (initialization).
   * @arg {string} name - Bone name
   * @arg {string} value - Formatted international phone number
   * @arg {string|undefined} lang - Language key
   * @arg {number|undefined} index - Index in the multiple array
   */
  "change",
])

const { t } = useI18n()
const boneState = inject("boneState")
const state = reactive({
  // parsePhoneNumber returns undefined for input it can't read: show that as typed
  value: computed(() =>
    props.value
      ? (parsePhoneNumber(state.reference, getCountry(state.dialCode))?.formatInternational() ?? state.reference)
      : state.dialCode + ""
  ),
  loading: false,
  reference: computed(() => parsePhoneNumber(props.value, getCountry(state.dialCode))?.formatNational() ?? props.value),
  country: computed(() => getCountry(state.dialCode)),
  // a hint on the format: the bone's own, else an example number of the selected country
  example: computed(
    () => boneState.params?.placeholder ?? getExampleNumber(state.country, examples)?.formatInternational() ?? ""
  ),
  unreadable: false,
  dialCode: "",
  countryInfo: [],
})

const countryInformation = ref(jsonData)
const phoneBone = ref(null)

function changeEvent(event) {
  const input = event.target.value?.trim()
  // only the dial code (e.g. after choosing a country) is no number yet
  if (!input || input === state.dialCode) {
    state.unreadable = false
    emit("change", props.name, "", props.lang, props.index)
    return
  }
  // parsePhoneNumber also reads text like "Tel. 0231 1"; formatting that would change it silently
  const number = parsePhoneNumber(input, state.country)
  state.unreadable = !number?.isValid()
  if (state.unreadable) {
    emit("change", props.name, input, props.lang, props.index)
    return
  }
  state.dialCode = "+" + number.countryCallingCode
  emit("change", props.name, new AsYouType().input(number.number), props.lang, props.index)
}

watchEffect(() => {
  if (phoneBone.value && phoneBone.value !== null && phoneBone.value !== null) {
    if (props.autofocus) {
      const { start } = useTimeoutFn(() => {
        phoneBone.value.focus()
      }, 600)

      start()
    }
  }
})

function handleSelect(e) {
  state.dialCode = e.target.value
  changeEvent({ target: { value: state.value } })
}

function getCountry(dialCode) {
  let result = state.countryInfo.filter((country) => country.dialCode === dialCode)
  result = result[0] ? result[0].code : "DE"
  return result
}

function getDefaultCode() {
  let defaultDialCode = boneState.bonestructure.default_country_code
    ? boneState.bonestructure.default_country_code
    : "+49"

  state.dialCode = defaultDialCode
}

function getCode(value) {
  const number = value ? parsePhoneNumber(value) : undefined
  if (number) return "+" + number.countryCallingCode
  return boneState.bonestructure.default_country_code ? boneState.bonestructure.default_country_code : "+49"
}

onMounted(() => {
  emit("change", props.name, props.value, props.lang, props.index) //init
  state.loading = true
  countryInformation.value.forEach((country) => {
    let temp = {}
    temp.name = country.name
    temp.code = country.code
    temp.emoji = country.emoji
    temp.dialCode = country.dialCodes ? country.dialCodes[0] : ""
    state.countryInfo.push(temp)
  })
  state.loading = false
  state.dialCode = getCode(props.value)
  // let available_countries = []
})
</script>
<style scoped>
wa-select {
  width: 6rem;
}
</style>
