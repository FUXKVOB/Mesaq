export type ProviderId =
  | 'openai'
  | 'openrouter'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'custom-openai'

export type Role = 'system' | 'user' | 'assistant'

export interface ChatAttachment {
  id: string
  name: string
  mimeType: string
  size: number
  kind: 'image' | 'text' | 'binary'
  textContent?: string
  previewUrl?: string
  base64Data?: string
}

export interface ChatMessage {
  id: string
  role: Role
  content: string
  createdAt: string
  provider?: ProviderId
  model?: string
  attachments?: ChatAttachment[]
}

export interface ChatSession {
  id: string
  title: string
  provider: ProviderId
  model: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
}

export interface ProviderSettings {
  apiKey: string
  baseUrl?: string
  model: string
  enabled: boolean
}

export interface AppSettings {
  systemPrompt: string
  temperature: number
  providers: Record<ProviderId, ProviderSettings>
}

export interface SendChatPayload {
  provider: ProviderId
  apiKey: string
  model: string
  baseUrl?: string
  systemPrompt?: string
  temperature?: number
  messages: Array<{
    role: Role
    content: string
    attachments?: ChatAttachment[]
  }>
}

export interface SendChatResult {
  content: string
  provider: ProviderId
  model: string
}
