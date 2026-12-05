// Окно «введите текст» внутри игры вместо window.prompt (18.11): в программе для ПК
// (Electron) prompt не поддерживается вовсе и молча ничего не делает, поэтому жалоба
// в чате, имя комплекта и причина отказа там не работали. Своё окно одинаково и в
// браузере, и в программе, и в Android-приложении.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import './ask-text.css'

interface Request {
  message: string
  value: string
  maxLength?: number
  /** Только вопрос «да или нет», без поля ввода. */
  confirm?: boolean
  resolve: (value: string | null) => void
}

let show: ((request: Request) => void) | null = null

/** Как window.prompt: строка после «Готово», null после «Отмена» или Esc. */
export function askText(message: string, value = '', opts: { maxLength?: number } = {}): Promise<string | null> {
  return new Promise(resolve => {
    if (!show) { resolve(null); return }
    show({ message, value, maxLength: opts.maxLength, resolve })
  })
}

/**
 * Как window.confirm, но внутри игры (05.12): в Android-приложении (WebView)
 * confirm молча отвечает «нет», и кнопки с подтверждением там просто не
 * срабатывали, например «Подать заявку» на район.
 */
export function askConfirm(message: string): Promise<boolean> {
  return new Promise(resolve => {
    if (!show) { resolve(false); return }
    show({ message, value: '', confirm: true, resolve: value => resolve(value !== null) })
  })
}

export function AskTextHost() {
  const [request, setRequest] = useState<Request | null>(null)
  const [value, setValue] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const yes = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    show = next => {
      setRequest(current => { current?.resolve(null); return next })
      setValue(next.value)
    }
    return () => { show = null }
  }, [])

  useEffect(() => {
    if (!request) return
    if (request.confirm) yes.current?.focus()
    else { input.current?.focus(); input.current?.select() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const close = (result: string | null) => {
    request?.resolve(result)
    setRequest(null)
  }
  const submit = (event: FormEvent) => { event.preventDefault(); close(value) }

  if (!request) return null
  return createPortal(
    <div className="ask-text" onMouseDown={event => { if (event.target === event.currentTarget) close(null) }}>
      <form className="ask-text__box" role="dialog" aria-modal="true" aria-labelledby="ask-text-message" onSubmit={submit}>
        {request.confirm
          ? <p id="ask-text-message" className="ask-text__question">{request.message}</p>
          : <>
            <label id="ask-text-message" htmlFor="ask-text-input">{request.message}</label>
            <input id="ask-text-input" ref={input} value={value} maxLength={request.maxLength}
              onChange={event => setValue(event.target.value)} autoComplete="off" />
          </>}
        <div className="ask-text__acts">
          <button type="button" className="ask-text__btn" onClick={() => close(null)}>Отмена</button>
          <button type="submit" ref={yes} className="ask-text__btn is-main">{request.confirm ? 'Да' : 'Готово'}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
