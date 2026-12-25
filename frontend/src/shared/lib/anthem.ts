// Гимн игры (Дима 25.12): трек «Девяносто третий год», сделан в Suno, прислал игрок.
// Проигрыватель один на вкладку, поэтому музыка не обрывается при переходах
// между местами. Сам не включается и до первого нажатия файл не скачивается.
import { useSyncExternalStore } from 'react'

import anthemUrl from '../assets/audio/gimn.mp3'

export const ANTHEM = { title: 'Девяносто третий год', sentBy: 'Stinger' } as const

export type AnthemState = 'off' | 'loading' | 'playing' | 'error'

let audio: HTMLAudioElement | null = null
let state: AnthemState = 'off'
const listeners = new Set<() => void>()

function set(next: AnthemState) {
  if (state === next) return
  state = next
  listeners.forEach(notify => notify())
}

function player(): HTMLAudioElement {
  if (audio) return audio
  audio = new Audio(anthemUrl)
  audio.addEventListener('playing', () => set('playing'))
  audio.addEventListener('waiting', () => { if (!audio!.paused) set('loading') })
  // Пауза с гарнитуры или шторки телефона тоже гасит кнопку.
  audio.addEventListener('pause', () => set('off'))
  audio.addEventListener('ended', () => set('off'))
  return audio
}

export function stopAnthem() {
  audio?.pause()
  set('off')
}

export async function toggleAnthem() {
  if (state === 'playing' || state === 'loading') return stopAnthem()
  // После сбоя загрузки старый проигрыватель файл не перечитает, нужен новый.
  if (state === 'error') audio = null
  const current = player()
  set('loading')
  try {
    await current.play()
  } catch (error) {
    // Выключили раньше, чем докачалось: это не сбой.
    if (current !== audio || (error as DOMException).name === 'AbortError') return
    set('error')
  }
}

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export const useAnthem = (): AnthemState => useSyncExternalStore(subscribe, () => state)
