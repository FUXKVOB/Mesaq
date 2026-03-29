import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import './styles/app.scss'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { AnimatePresence, motion } from 'framer-motion'
import { loadSettings, saveSettings, sendChat } from './lib/tauri'
import type { AppSettings, ChatAttachment, ChatMessage, ChatSession, ProviderId, Role } from './types'

const CHAT_STORAGE_KEY = 'mesaq-chats'
const MAX_ATTACHMENT_SIZE = 25 * 1024 * 1024
const TEXT_ATTACHMENT_TYPES = ['text/', 'application/json', 'application/xml', 'application/javascript']

type ProviderMeta = {
  label: string
  short: string
  image?: string
  theme: string
  defaultBaseUrl?: string
  modelExamples: string[]
}

const providerMeta: Record<ProviderId, ProviderMeta> = {
  openai: {
    label: 'OpenAI',
    short: 'OA',
    image: '/gpt.png',
    theme: 'openai',
    defaultBaseUrl: 'https://api.openai.com',
    modelExamples: ['gpt-5.2', 'gpt-5.2-pro', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano'],
  },
  openrouter: {
    label: 'OpenRouter',
    short: 'OR',
    image: '/openrouter.png',
    theme: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api',
    modelExamples: ['openrouter/auto'],
  },
  deepseek: {
    label: 'DeepSeek',
    short: 'DS',
    image: '/deepseek-logo.png',
    theme: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com',
    modelExamples: ['deepseek-chat', 'deepseek-reasoner'],
  },
  anthropic: {
    label: 'Anthropic',
    short: 'AN',
    image: '/claude.png',
    theme: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    modelExamples: [
      'claude-opus-4-1-20250805',
      'claude-opus-4-20250514',
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-latest',
      'claude-3-5-haiku-latest',
      'claude-3-haiku-20240307',
    ],
  },
  gemini: {
    label: 'Gemini',
    short: 'GM',
    image: '/Gemini.png',
    theme: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    modelExamples: ['gemini-3-pro-preview', 'gemini-3-flash-preview', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
  },
  'custom-openai': {
    label: 'Compatible',
    short: 'CX',
    theme: 'compatible',
    modelExamples: ['your-model-name'],
  },
}

const visibleProviders: ProviderId[] = ['openai', 'openrouter', 'deepseek', 'anthropic', 'gemini']

const defaultSettings: AppSettings = {
  systemPrompt:
    'Ты полезный и внимательный AI-ассистент. Отвечай на русском языке, если пользователь не попросил иначе.',
  temperature: 0.7,
  providers: {
    openai: { apiKey: '', baseUrl: 'https://api.openai.com', model: 'gpt-5.2', enabled: true },
    openrouter: { apiKey: '', baseUrl: 'https://openrouter.ai/api', model: 'openrouter/auto', enabled: false },
    deepseek: { apiKey: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', enabled: false },
    anthropic: { apiKey: '', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514', enabled: false },
    gemini: { apiKey: '', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', enabled: false },
    'custom-openai': { apiKey: '', baseUrl: '', model: 'your-model-name', enabled: false },
  },
}

const createId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`

const createMessage = (role: Role, content: string, provider?: ProviderId, model?: string): ChatMessage => ({
  id: createId(),
  role,
  content,
  createdAt: new Date().toISOString(),
  provider,
  model,
})

function sanitizeChatsForStorage(chats: ChatSession[]) {
  return chats.map((chat) => ({
    ...chat,
    messages: chat.messages.map((message) => ({
      ...message,
      attachments: message.attachments?.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        kind: attachment.kind,
        previewUrl: undefined,
        base64Data: undefined,
        textContent: undefined,
      })),
    })),
  }))
}

function isTextAttachment(file: File) {
  const name = file.name.toLowerCase()
  return (
    TEXT_ATTACHMENT_TYPES.some((type) => file.type.startsWith(type) || file.type === type) ||
    name.endsWith('.pdf') ||
    name.endsWith('.docx') ||
    name.endsWith('.xlsx') ||
    name.endsWith('.csv')
  )
}

function attachmentKind(file: File): ChatAttachment['kind'] {
  if (file.type.startsWith('image/')) return 'image'
  if (isTextAttachment(file)) return 'text'
  return 'binary'
}

async function fileToAttachment(file: File): Promise<ChatAttachment> {
  const kind = attachmentKind(file)
  const attachment: ChatAttachment = {
    id: createId(),
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    kind,
  }

  if (kind === 'text') {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      attachment.textContent = await extractPdfText(file)
    } else if (
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.name.toLowerCase().endsWith('.docx')
    ) {
      attachment.textContent = await extractDocxText(file)
    } else if (
      file.type.includes('spreadsheet') ||
      file.type.includes('excel') ||
      file.name.toLowerCase().endsWith('.xlsx') ||
      file.name.toLowerCase().endsWith('.csv')
    ) {
      attachment.textContent = await extractSpreadsheetText(file)
    } else {
      attachment.textContent = (await file.text()).slice(0, 120_000)
    }
  }

  if (kind === 'image') {
    attachment.previewUrl = URL.createObjectURL(file)
    attachment.base64Data = await readImageAsBase64(file)
  }

  return attachment
}

async function readImageAsBase64(file: File) {
  const arrayBuffer = await file.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(arrayBuffer)
  const chunkSize = 0x8000

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }

  return btoa(binary)
}

async function extractPdfText(file: File) {
  const pdfjsLib = await import('pdfjs-dist')
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString()
  const data = new Uint8Array(await file.arrayBuffer())
  const pdf = await pdfjsLib.getDocument({ data }).promise
  const pages: string[] = []

  for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
    const page = await pdf.getPage(pageIndex)
    const content = await page.getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
    pages.push(text)
  }

  return pages.join('\n\n').slice(0, 120_000)
}

async function extractDocxText(file: File) {
  const mammoth = await import('mammoth')
  const arrayBuffer = await file.arrayBuffer()
  const result = await mammoth.extractRawText({ arrayBuffer })
  return result.value.slice(0, 120_000)
}

async function extractSpreadsheetText(file: File) {
  const XLSX = await import('xlsx')
  const arrayBuffer = await file.arrayBuffer()
  const workbook = XLSX.read(arrayBuffer, { type: 'array' })
  const sheets = workbook.SheetNames.map((sheetName) => {
    const worksheet = workbook.Sheets[sheetName]
    const csv = XLSX.utils.sheet_to_csv(worksheet)
    return `Sheet: ${sheetName}\n${csv}`
  })

  return sheets.join('\n\n').slice(0, 120_000)
}

function buildMessageContent(content: string, attachments: ChatAttachment[]) {
  if (!attachments.length) return content

  const sections = attachments.map((attachment) => {
    const contentBlock =
      attachment.kind === 'text' && attachment.textContent
        ? attachment.textContent
        : '[binary file attached by user]'

    return `file: ${attachment.name}\ntype: ${attachment.mimeType}\nsize: ${attachment.size}\ncontent:\n${contentBlock}`
  })

  return `${content}\n\nAttached files:\n${sections.join('\n\n')}`.trim()
}

const createSession = (provider: ProviderId, model: string): ChatSession => ({
  id: createId(),
  title: 'Новый чат',
  provider,
  model,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
})

function loadLocalChats(): ChatSession[] {
  const raw = window.localStorage.getItem(CHAT_STORAGE_KEY)
  if (!raw) return [createSession('openai', defaultSettings.providers.openai.model)]

  try {
    const parsed = JSON.parse(raw) as ChatSession[]
    const migrated = parsed.map((chat) => ({
      ...chat,
      messages: chat.messages.filter((message) => message.content !== 'Готов. Выбери провайдера, модель и напиши сообщение.'),
    }))
    const sanitized = migrated.map((chat) => ({
      ...chat,
      messages: chat.messages.filter((message) => !isBootstrapMessageStrict(message)),
    }))

    return sanitized.length ? sanitized : [createSession('openai', defaultSettings.providers.openai.model)]
  } catch {
    return [createSession('openai', defaultSettings.providers.openai.model)]
  }
}

function useOutsideClose<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T | null>(null)

  useEffect(() => {
    function handlePointer(event: MouseEvent) {
      if (!ref.current || ref.current.contains(event.target as Node)) return
      onClose()
    }

    document.addEventListener('mousedown', handlePointer)
    return () => document.removeEventListener('mousedown', handlePointer)
  }, [onClose])

  return ref
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="icon">
      {children}
    </svg>
  )
}

function ProviderAvatar({ provider, size = 'default' }: { provider: ProviderId; size?: 'default' | 'small' | 'tiny' }) {
  const meta = providerMeta[provider]
  const sizeClass =
    size === 'tiny' ? 'provider-avatar provider-avatar--tiny' : size === 'small' ? 'provider-avatar provider-avatar--small' : 'provider-avatar'

  if (meta.image) {
    return <img className={sizeClass} src={meta.image} alt={meta.label} />
  }

  return <div className={`${sizeClass} provider-fallback`}>{meta.short}</div>
}

const dropdownMotion = {
  initial: { opacity: 0, y: -6, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -4, scale: 0.985 },
  transition: { duration: 0.16, ease: 'easeOut' as const },
}

const panelMotion = {
  initial: { opacity: 0, x: 12 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: 12 },
  transition: { duration: 0.18, ease: 'easeOut' as const },
}

const listItemMotion = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
  transition: { duration: 0.18, ease: 'easeOut' as const },
}

function isBootstrapMessageStrict(message: ChatMessage) {
  if (isBootstrapMessage(message)) return true
  if (message.role !== 'assistant') return false

  const normalized = message.content.toLowerCase().trim()

  return (
    normalized === 'готов. выбери модель сверху и отправь сообщение.' ||
    normalized === 'готов. выбери провайдера, модель и напиши сообщение.' ||
    normalized.includes('выбери модель сверху и отправь сообщение') ||
    normalized.includes('выбери провайдера, модель и напиши сообщение') ||
    normalized.includes('р“рѕс‚рѕрІ. р’с‹р±рµсђрё') ||
    normalized.includes('р’с‹р±рµсђрё рїсђрѕрір°р№рґрµсђр°, рјрѕрґрµр»сњ')
  )
}

function isBootstrapMessage(message: ChatMessage) {
  return message.role === 'assistant' && (
    message.content === 'Готов. Выбери провайдера, модель и напиши сообщение.' ||
    message.content.includes('Выбери провайдера, модель и напиши сообщение.') ||
    message.content.includes('Р’С‹Р±РµСЂРё РїСЂРѕРІР°Р№РґРµСЂР°, РјРѕРґРµР»СЊ Рё РЅР°РїРёС€Рё СЃРѕРѕР±С‰РµРЅРёРµ.')
  )
}

function App() {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings)
  const [chats, setChats] = useState<ChatSession[]>(() => loadLocalChats())
  const [activeChatId, setActiveChatId] = useState<string>(() => loadLocalChats()[0]?.id ?? '')
  const [draft, setDraft] = useState('')
  const [chatSearch, setChatSearch] = useState('')
  const [status, setStatus] = useState('Готов')
  const [isSending, setIsSending] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [openMenu, setOpenMenu] = useState<'provider' | 'model' | null>(null)
  const [isMaximized, setIsMaximized] = useState(false)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([])
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    loadSettings(defaultSettings)
      .then(setSettings)
      .catch((error: Error) => setStatus(error.message))
  }, [])

  useEffect(() => {
    const appWindow = getCurrentWindow()

    appWindow.isMaximized().then(setIsMaximized).catch(() => undefined)

    let unlisten: (() => void) | undefined

    appWindow.onResized(async () => {
      try {
        setIsMaximized(await appWindow.isMaximized())
      } catch {
        // ignore
      }
    }).then((fn) => {
      unlisten = fn
    }).catch(() => undefined)

    return () => {
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(sanitizeChatsForStorage(chats)))
  }, [chats])

  const activeChat = useMemo(() => chats.find((chat) => chat.id === activeChatId) ?? chats[0], [activeChatId, chats])
  const currentProvider = activeChat?.provider ?? 'openai'
  const currentTheme = providerMeta[currentProvider].theme
  const currentProviderSettings = settings.providers[currentProvider]

  const providerMenuRef = useOutsideClose<HTMLDivElement>(() => setOpenMenu((current) => (current === 'provider' ? null : current)))
  const modelMenuRef = useOutsideClose<HTMLDivElement>(() => setOpenMenu((current) => (current === 'model' ? null : current)))

  const currentModels = useMemo(() => {
    const models = providerMeta[currentProvider].modelExamples
    const selectedModel = activeChat?.model ?? settings.providers[currentProvider].model

    return models.includes(selectedModel) ? models : [selectedModel, ...models]
  }, [activeChat?.model, currentProvider, settings.providers])

  const filteredChats = useMemo(() => {
    const query = chatSearch.trim().toLowerCase()
    if (!query) return chats

    return chats.filter((chat) => {
      const provider = providerMeta[chat.provider]?.label ?? chat.provider
      return `${chat.title} ${chat.model} ${provider}`.toLowerCase().includes(query)
    })
  }, [chatSearch, chats])

  const visibleMessages = useMemo(
    () => activeChat?.messages.filter((message) => !isBootstrapMessageStrict(message)) ?? [],
    [activeChat],
  )
  const isEmptyChat = visibleMessages.length === 0

  function updateChat(chatId: string, updater: (chat: ChatSession) => ChatSession) {
    setChats((current) => current.map((chat) => (chat.id === chatId ? updater(chat) : chat)))
  }

  async function persistSettings(next: AppSettings) {
    setSettings(next)
    try {
      await saveSettings(next)
      setStatus('Настройки сохранены')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Не удалось сохранить настройки')
    }
  }

  function handleCreateChat() {
    const session = createSession(currentProvider, settings.providers[currentProvider].model)
    setChats((current) => [session, ...current])
    setActiveChatId(session.id)
  }

  function handleDeleteChat(chatId: string) {
    setChats((current) => {
      const next = current.filter((chat) => chat.id !== chatId)
      const safe = next.length ? next : [createSession('openai', settings.providers.openai.model)]
      setActiveChatId(safe[0].id)
      return safe
    })
  }

  function handleOpenStartScreen() {
    if (activeChat && activeChat.messages.length === 0) return
    handleCreateChat()
  }

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList?.length) return

    const files = Array.from(fileList)
    const oversized = files.find((file) => file.size > MAX_ATTACHMENT_SIZE)
    if (oversized) {
      setStatus(`Файл ${oversized.name} больше 25 MB`)
      return
    }

    const attachments = await Promise.all(files.map(fileToAttachment))
    setPendingAttachments((current) => [...current, ...attachments])
    setStatus(`Добавлено файлов: ${attachments.length}`)
  }

  function handleRemoveAttachment(attachmentId: string) {
    setPendingAttachments((current) => {
      const match = current.find((attachment) => attachment.id === attachmentId)
      if (match?.previewUrl) {
        URL.revokeObjectURL(match.previewUrl)
      }
      return current.filter((attachment) => attachment.id !== attachmentId)
    })
  }

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || isSending) return
    event.preventDefault()
    if (!draft.trim() && !pendingAttachments.length) return
    void handleSubmit(event as unknown as FormEvent)
  }

  function handleProviderChange(provider: ProviderId) {
    if (!activeChat) return
    updateChat(activeChat.id, (chat) => ({
      ...chat,
      provider,
      model: settings.providers[provider].model,
      updatedAt: new Date().toISOString(),
    }))
    setOpenMenu(null)
  }

  function handleModelChange(provider: ProviderId, model: string) {
    if (!activeChat) return
    updateChat(activeChat.id, (chat) => ({
      ...chat,
      provider,
      model,
      updatedAt: new Date().toISOString(),
    }))
    setOpenMenu(null)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!activeChat || (!draft.trim() && !pendingAttachments.length)) return

    const config = settings.providers[activeChat.provider]
    if (!config.apiKey.trim()) {
      setStatus(`Для ${providerMeta[activeChat.provider].label} нужен API-ключ`)
      setShowSettings(true)
      return
    }

    const userMessage = {
      ...createMessage('user', draft.trim(), activeChat.provider, activeChat.model),
      attachments: pendingAttachments,
    }
    const nextMessages = [...activeChat.messages, userMessage]

    updateChat(activeChat.id, (chat) => ({
      ...chat,
      title: chat.messages.length <= 1 ? (userMessage.content || pendingAttachments[0]?.name || 'Новый чат').slice(0, 44) : chat.title,
      updatedAt: new Date().toISOString(),
      messages: nextMessages,
    }))

    setDraft('')
    setPendingAttachments([])
    setIsSending(true)
    setStatus(`Запрос к ${providerMeta[activeChat.provider].label}`)

    try {
      const result = await sendChat({
        provider: activeChat.provider,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        model: activeChat.model,
        systemPrompt: settings.systemPrompt,
        temperature: settings.temperature,
        messages: nextMessages.map(({ role, content, attachments }) => ({
          role,
          content: buildMessageContent(content, attachments ?? []),
          attachments,
        })),
      })

      updateChat(activeChat.id, (chat) => ({
        ...chat,
        updatedAt: new Date().toISOString(),
        messages: [...chat.messages, createMessage('assistant', result.content, result.provider, result.model)],
      }))
      setStatus(`${providerMeta[activeChat.provider].label} ответил`)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Ошибка запроса'
      updateChat(activeChat.id, (chat) => ({
        ...chat,
        updatedAt: new Date().toISOString(),
        messages: [...chat.messages, createMessage('assistant', `Ошибка: ${message}`, activeChat.provider, activeChat.model)],
      }))
      setStatus(message)
    } finally {
      setIsSending(false)
    }
  }

  async function handleMinimize() {
    try {
      await getCurrentWindow().minimize()
    } catch {
      // ignore
    }
  }

  async function handleToggleMaximize() {
    try {
      await getCurrentWindow().toggleMaximize()
      setIsMaximized(await getCurrentWindow().isMaximized())
    } catch {
      // ignore
    }
  }

  async function handleClose() {
    try {
      await getCurrentWindow().close()
    } catch {
      // ignore
    }
  }

  return (
    <main className={`desktop-shell ${isSidebarCollapsed ? 'desktop-shell--sidebar-collapsed' : ''}`} data-theme={currentTheme}>
      <aside className="sidebar">
        <div className="sidebar__top">
          <div className="brand">
            <img className="brand__logo" src="/logo.png" alt="Mesaq" />
            <div>
              <span className="meta-label">Mesaq</span>
              <strong>Чаты</strong>
            </div>
          </div>

          <button className="new-chat-button" type="button" onClick={handleCreateChat}>
            <Icon>
              <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </Icon>
            New chat
          </button>

          <label className="search-box">
            <Icon>
              <path d="m21 21-4.35-4.35M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </Icon>
            <input value={chatSearch} onChange={(event) => setChatSearch(event.target.value)} placeholder="Search" />
          </label>
        </div>

        <div className="sidebar__section">
          <span className="meta-label">Recents</span>
          <div className="history-list">
            <AnimatePresence initial={false}>
              {filteredChats.map((chat) => (
                <motion.button
                  layout
                  {...listItemMotion}
                  key={chat.id}
                  type="button"
                  className={`history-row ${chat.id === activeChat?.id ? 'active' : ''}`}
                  onClick={() => setActiveChatId(chat.id)}
                >
                  <ProviderAvatar provider={chat.provider} size="tiny" />
                  <div className="history-row__text">
                    <strong>{chat.title || 'Новый чат'}</strong>
                    <span>{chat.model}</span>
                  </div>
                </motion.button>
              ))}
            </AnimatePresence>
          </div>
        </div>

        <div className="sidebar__footer">
          <button className="sidebar-link" type="button" onClick={() => setShowSettings(true)}>
            <Icon>
              <path d="M12 3v3M12 18v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M3 12h3M18 12h3M4.9 19.1 7 17M17 7l2.1-2.1" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <circle cx="12" cy="12" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.7" />
            </Icon>
            Customize
          </button>
          {activeChat ? (
            <button className="sidebar-link danger" type="button" onClick={() => handleDeleteChat(activeChat.id)}>
              Delete chat
            </button>
          ) : null}
        </div>
      </aside>

      <section className="workspace">
        <header className="toolbar" data-tauri-drag-region>
          <div className="toolbar__left no-drag">
            <button className="toolbar-icon" type="button" onClick={() => setIsSidebarCollapsed((current) => !current)}>
              <Icon>
                <path d="M4 7h16M4 12h16M4 17h10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </Icon>
            </button>
            <button className="toolbar-icon" type="button" onClick={handleOpenStartScreen}>
              <Icon>
                <path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </Icon>
            </button>
          </div>

          <div className="toolbar__title" data-tauri-drag-region>
            <span>Mesaq</span>
          </div>

          <div className="toolbar__right no-drag">
            <div className="status-chip">{status}</div>
            <button className="window-control" type="button" onClick={handleMinimize}>
              <span />
            </button>
            <button className="window-control" type="button" onClick={handleToggleMaximize}>
              {isMaximized ? (
                <Icon>
                  <path d="M9 9h8v8H9zM7 7h8" fill="none" stroke="currentColor" strokeWidth="1.6" />
                </Icon>
              ) : (
                <Icon>
                  <path d="M7 7h10v10H7z" fill="none" stroke="currentColor" strokeWidth="1.6" />
                </Icon>
              )}
            </button>
            <button className="window-control window-control--close" type="button" onClick={handleClose}>
              <Icon>
                <path d="m7 7 10 10M17 7 7 17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </Icon>
            </button>
          </div>
        </header>

        <div className="canvas">
          <motion.div
            layout
            className={`composer-card ${isEmptyChat ? 'composer-card--empty' : 'composer-card--conversation'}`}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: 'easeOut' }}
          >
            {!isEmptyChat ? (
              <div className="chat-header">
                <div className="chat-header__meta">
                  <ProviderAvatar provider={currentProvider} size="small" />
                  <div>
                    <strong>{activeChat?.title || 'Новый чат'}</strong>
                    <span>{providerMeta[currentProvider].label} · {activeChat?.model ?? settings.providers[currentProvider].model}</span>
                  </div>
                </div>
              </div>
            ) : null}

            <div className={`messages ${isEmptyChat ? 'messages--empty' : 'messages--conversation'}`}>
              <AnimatePresence initial={false}>
                {visibleMessages.map((message, index) => (
                  <motion.article
                    layout
                    key={message.id}
                    className={`message ${message.role}`}
                    initial={{ opacity: 0, y: 12, scale: 0.995 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2, delay: Math.min(index * 0.02, 0.12), ease: 'easeOut' }}
                  >
                    <div className="message__meta">
                      <span>{message.role === 'user' ? 'You' : providerMeta[message.provider ?? currentProvider].label}</span>
                      <span>{new Date(message.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                    {message.attachments?.length ? (
                      <div className="message-attachments">
                        {message.attachments.map((attachment) => (
                          <div key={attachment.id} className="attachment-pill">
                            {attachment.previewUrl ? <img src={attachment.previewUrl} alt={attachment.name} className="attachment-pill__preview" /> : null}
                            <span>{attachment.name}</span>
                            <small>{Math.round(attachment.size / 1024)} KB</small>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <p>{message.content}</p>
                  </motion.article>
                ))}
                {isSending ? (
                  <motion.article
                    layout
                    key="typing-indicator"
                    className="message assistant message--typing"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                  >
                    <div className="message__meta">
                      <span>{providerMeta[currentProvider].label}</span>
                      <span>typing...</span>
                    </div>
                    <div className="typing-indicator" aria-label="AI is responding">
                      <span />
                      <span />
                      <span />
                    </div>
                  </motion.article>
                ) : null}
              </AnimatePresence>
            </div>

            <div className={isEmptyChat ? 'empty-scene' : 'composer-dock'}>
              {isEmptyChat ? (
                <div className="empty-scene__header">
                  <div className="empty-scene__badge">Mesaq workspace</div>
                  <h1>Start a new conversation</h1>
                </div>
              ) : null}

            <form className={`prompt-box ${isEmptyChat ? 'prompt-box--empty' : ''}`} onSubmit={handleSubmit}>
              <input
                ref={fileInputRef}
                hidden
                multiple
                type="file"
                onChange={(event) => {
                  void handleFilesSelected(event.target.files)
                  event.target.value = ''
                }}
              />
              {pendingAttachments.length ? (
                <div className="composer-attachments">
                  {pendingAttachments.map((attachment) => (
                    <button key={attachment.id} type="button" className="composer-attachment" onClick={() => handleRemoveAttachment(attachment.id)}>
                      {attachment.previewUrl ? <img src={attachment.previewUrl} alt={attachment.name} className="attachment-pill__preview" /> : null}
                      <span>{attachment.name}</span>
                      <small>{Math.round(attachment.size / 1024)} KB</small>
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="prompt-box__input">
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleDraftKeyDown}
                  placeholder={isEmptyChat ? 'How can I help you today?' : 'Message Mesaq...'}
                  rows={4}
                />
              </div>

              <div className="prompt-box__footer">
                <div className="selectors">
                  <button className="attach-button" type="button" onClick={() => fileInputRef.current?.click()}>
                    <Icon>
                      <path d="M8 12.5 14.5 6a3 3 0 1 1 4.25 4.24l-8.13 8.14a5 5 0 0 1-7.07-7.07l8.49-8.49" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                    </Icon>
                  </button>
                  <div className="dropdown" ref={providerMenuRef}>
                    <button
                      className={`dropdown-trigger ${openMenu === 'provider' ? 'open' : ''}`}
                      type="button"
                      onClick={() => setOpenMenu((current) => (current === 'provider' ? null : 'provider'))}
                    >
                      <ProviderAvatar provider={currentProvider} size="tiny" />
                      <span>{providerMeta[currentProvider].label}</span>
                      <Icon>
                        <path d="m7 10 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                      </Icon>
                    </button>

                    <AnimatePresence>
                      {openMenu === 'provider' ? (
                        <motion.div className="dropdown-menu" {...dropdownMotion}>
                          {visibleProviders.map((provider) => (
                            <motion.button
                              whileHover={{ x: 2 }}
                              whileTap={{ scale: 0.985 }}
                              key={provider}
                              type="button"
                              className="dropdown-item"
                              onClick={() => handleProviderChange(provider)}
                            >
                              <ProviderAvatar provider={provider} size="tiny" />
                              <span>{providerMeta[provider].label}</span>
                            </motion.button>
                          ))}
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </div>

                  <div className="dropdown dropdown--wide" ref={modelMenuRef}>
                    <button
                      className={`dropdown-trigger ${openMenu === 'model' ? 'open' : ''}`}
                      type="button"
                      onClick={() => setOpenMenu((current) => (current === 'model' ? null : 'model'))}
                    >
                      <ProviderAvatar provider={currentProvider} size="tiny" />
                      <span>{activeChat?.model ?? settings.providers[currentProvider].model}</span>
                      <Icon>
                        <path d="m7 10 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                      </Icon>
                    </button>

                    <AnimatePresence>
                      {openMenu === 'model' ? (
                        <motion.div className="dropdown-menu dropdown-menu--models" {...dropdownMotion}>
                          <motion.div
                            className="dropdown-group"
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.16, ease: 'easeOut' }}
                          >
                            <div className="dropdown-group__label">
                              <ProviderAvatar provider={currentProvider} size="tiny" />
                              <span>{providerMeta[currentProvider].label}</span>
                            </div>
                            {currentModels.map((model, modelIndex) => (
                              <motion.button
                                whileHover={{ x: 2 }}
                                whileTap={{ scale: 0.985 }}
                                key={`${currentProvider}-${model}`}
                                type="button"
                                className={`dropdown-item ${activeChat?.model === model ? 'active' : ''}`}
                                onClick={() => handleModelChange(currentProvider, model)}
                                transition={{ duration: 0.16, delay: modelIndex * 0.018, ease: 'easeOut' }}
                              >
                                <ProviderAvatar provider={currentProvider} size="tiny" />
                                <span>{model}</span>
                              </motion.button>
                            ))}
                          </motion.div>
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </div>
                </div>

                <button className="submit-button" type="submit" disabled={isSending || !draft.trim()}>
                  {isSending ? (
                    <span className="submit-button__loader" aria-hidden="true" />
                  ) : (
                    <Icon>
                      <path d="M4 12h12" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                      <path d="m11 5 7 7-7 7" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    </Icon>
                  )}
                </button>
              </div>
            </form>
            </div>
          </motion.div>
        </div>
      </section>

      <AnimatePresence>
        {showSettings ? (
          <>
            <motion.button
              aria-label="Close settings"
              className="settings-backdrop"
              type="button"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              onClick={() => setShowSettings(false)}
            />
            <motion.aside className="settings-panel" {...panelMotion}>
              <div className="settings-panel__head">
                <div>
                  <span className="meta-label">User settings</span>
                  <h2>Customize</h2>
                </div>
                <button className="toolbar-icon" type="button" onClick={() => setShowSettings(false)}>
                  <Icon>
                    <path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </Icon>
                </button>
              </div>

              <div className="settings-provider-card">
                <div className="settings-provider-card__title">
                  <ProviderAvatar provider={currentProvider} size="small" />
                  <div>
                    <strong>{providerMeta[currentProvider].label}</strong>
                    <span>{activeChat?.model ?? settings.providers[currentProvider].model}</span>
                  </div>
                </div>
                <div className="settings-provider-card__meta">
                  <span>{currentProviderSettings.apiKey ? 'API key connected' : 'API key missing'}</span>
                  <span>{currentProviderSettings.baseUrl ?? providerMeta[currentProvider].defaultBaseUrl ?? ''}</span>
                </div>
              </div>

              <section className="settings-section">
                <div className="settings-section__head">
                  <strong>Providers</strong>
                  <span>Switch credentials and defaults per model company.</span>
                </div>
                <div className="settings-grid">
                  {visibleProviders.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className={`provider-chip ${provider === currentProvider ? 'active' : ''}`}
                      onClick={() => handleProviderChange(provider)}
                    >
                      <ProviderAvatar provider={provider} size="tiny" />
                      <span>{providerMeta[provider].label}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section__head">
                  <strong>Assistant behavior</strong>
                  <span>Global defaults applied to every new request.</span>
                </div>
                <label className="field">
                  <span>System prompt</span>
                  <textarea
                    value={settings.systemPrompt}
                    rows={4}
                    onChange={(event) => setSettings((current) => ({ ...current, systemPrompt: event.target.value }))}
                    onBlur={() => void persistSettings(settings)}
                  />
                </label>

                <label className="field">
                  <span>Temperature</span>
                  <input
                    type="number"
                    min="0"
                    max="2"
                    step="0.1"
                    value={settings.temperature}
                    onChange={(event) => setSettings((current) => ({ ...current, temperature: Number(event.target.value) || 0 }))}
                    onBlur={() => void persistSettings(settings)}
                  />
                </label>
              </section>

              <section className="settings-section">
                <div className="settings-section__head">
                  <strong>{providerMeta[currentProvider].label} connection</strong>
                  <span>Stored locally on this device.</span>
                </div>
                <label className="field">
                  <span>API key</span>
                  <input
                    type="password"
                    value={currentProviderSettings.apiKey}
                    onChange={(event) =>
                      void persistSettings({
                        ...settings,
                        providers: {
                          ...settings.providers,
                          [currentProvider]: { ...currentProviderSettings, apiKey: event.target.value },
                        },
                      })
                    }
                  />
                </label>

                <label className="field">
                  <span>Base URL</span>
                  <input
                    value={currentProviderSettings.baseUrl ?? providerMeta[currentProvider].defaultBaseUrl ?? ''}
                    onChange={(event) =>
                      void persistSettings({
                        ...settings,
                        providers: {
                          ...settings.providers,
                          [currentProvider]: { ...currentProviderSettings, baseUrl: event.target.value },
                        },
                      })
                    }
                  />
                </label>
              </section>
            </motion.aside>
          </>
        ) : null}
      </AnimatePresence>
    </main>
  )
}

export default App
