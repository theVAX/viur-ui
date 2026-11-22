export class HTTPError extends Error {
  constructor(statusCode, statusText, message, response = null) {
    super(message || statusText)
    this.statusCode = statusCode
    this.statusText = statusText
    this.response = response
  }
}
