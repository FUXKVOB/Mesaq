import { invoke } from '@tauri-apps/api/core'
import type { AppSettings, SendChatPayload, SendChatResult } from '../types'

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown
  }
}

export const isTauri = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__

const STORAGE_KEY = 'mesaq-settings'

export async function loadSettings(defaultSettings: AppSettings): Promise<AppSettings> {
  if (!isTauri()) {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? { ...defaultSettings, ...JSON.parse(raw) } : defaultSettings
  }

  return invoke<AppSettings>('load_settings', { defaultSettings })
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!isTauri()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
    return
  }

  await invoke('save_settings', { settings })
}

export async function sendChat(payload: SendChatPayload): Promise<SendChatResult> {
  if (!isTauri()) {
    throw new Error('Отправка запросов с ключами доступна в Tauri-режиме.')
  }

  return invoke<SendChatResult>('send_chat', { request: payload })
}
