// AbortSignal.any() isn't available on older Android WebViews. Composing
// signals must not make an otherwise working model request fail before fetch.
export function linkAbortSignals(signals) {
  const controller = new AbortController()
  const listeners = new Map()
  const dispose = () => {
    for (const [signal, abort] of listeners) signal.removeEventListener('abort', abort)
    listeners.clear()
  }
  for (const signal of new Set(signals.filter(Boolean))) {
    const abort = () => { controller.abort(signal.reason); dispose() }
    if (signal.aborted) { abort(); break }
    listeners.set(signal, abort)
    signal.addEventListener('abort', abort, { once: true })
  }
  return { signal: controller.signal, dispose }
}

export function requestDeadline(parent, timeoutMs) {
  const timerController = new AbortController()
  const linked = linkAbortSignals([parent, timerController.signal])
  const timer = setTimeout(() => timerController.abort(new DOMException('模型请求超时', 'TimeoutError')), timeoutMs)
  return { signal: linked.signal, dispose() { clearTimeout(timer); linked.dispose() } }
}
