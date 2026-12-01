/**
 * Agent service — OpenAI-compatible streaming chat client.
 *
 * Supports any endpoint that implements the /v1/chat/completions API with
 * SSE streaming (OpenAI, local Ollama, LM Studio, etc.). Configuration is
 * stored in localStorage and can be changed via Preferences > AI.
 *
 * When "Agent mode" is enabled the client also runs an OpenAI-style
 * function-calling loop: the model may request one of the tools defined in
 * `./ai/tools`, we execute it against the running app, feed the result back,
 * and repeat until the model produces a final natural-language answer.
 */

import { TOOL_SCHEMAS, runTool, describeToolCall } from './ai/tools'
import { collectPageContext } from './pageContext'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AiSettings {
  endpoint: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  /** When true, the assistant may call ChemThisTry tools (function calling)
   *  to read/create sheets, plot graphs, fit curves, run commands, etc.
   *  Requires a model/endpoint that supports the OpenAI tools API. */
  agentMode?: boolean
  /** When true, every user turn automatically appends a screenshot of the
   *  currently-open document (active workspace pane) plus a concise text
   *  summary of its data, so the model can see what the user is looking at.
   *  Default OFF. */
  includePageContext?: boolean
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: number
  /** True when the assistant is still generating tokens. */
  streaming?: boolean
  /** Error message if the call failed. */
  error?: string
  /** Attached images (data URLs) for user messages — enables multimodal input. */
  images?: string[]
}

export type StreamCallback = (delta: string) => void

// ---------------------------------------------------------------------------
// Multimodal helpers
// ---------------------------------------------------------------------------

/** Max edge length (px) for an uploaded image before it is downsampled. Keeps
 *  the base64 payload (and therefore the token cost) under control. */
const MAX_IMAGE_EDGE = 1568

/**
 * Convert a text + attached images into the OpenAI multimodal `content` shape.
 * When there are no images it returns the plain string (cheapest path);
 * otherwise an array of `{type:'text'}` / `{type:'image_url'}` parts.
 */
export function toApiContent(
  text: string,
  images?: string[],
): string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> {
  if (!images || images.length === 0) return text
  const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = []
  if (text && text.trim()) parts.push({ type: 'text', text })
  for (const url of images) parts.push({ type: 'image_url', image_url: { url } })
  return parts
}

/**
 * Read an image File, downsample it so the longest edge is <= MAX_IMAGE_EDGE,
 * and return a JPEG data URL. Used by the Agent composer so users can paste
 * screenshots / spectra / structures without blowing up the context window.
 */
export function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read image file'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('Failed to decode image'))
      img.onload = () => {
        const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) { resolve(reader.result as string); return }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.8))
      }
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  })
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_SYSTEM_PROMPT =
  'You are a knowledgeable chemistry and data analysis assistant integrated into ChemThisTry,' +
  ' a scientific graphing and molecular modelling application. Answer questions about chemistry,' +
  ' molecular structures, spectroscopy, crystallography, data fitting, statistical analysis,' +
  ' and scientific visualization. Be concise and accurate. Use LaTeX for equations when helpful.'

const AGENT_SYSTEM_PROMPT =
  DEFAULT_SYSTEM_PROMPT +
  '\n\nYou are running as an agent inside ChemThisTry and can operate the app through tools.' +
  ' Use the tools to inspect the project, create and populate data sheets, add columns and formula' +
  ' columns, plot graphs, compute statistics, fit curves, open documents, and run commands.' +
  ' Guidelines:\n' +
  '- Call list_documents first when you need to reference existing sheets or graphs.\n' +
  '- Reference sheets and columns by their human-readable names.\n' +
  '- When the user asks you to build or change something in the app, DO IT with the tools rather' +
  ' than only describing how.\n' +
  '- After the tools succeed, give a short summary of what you did. Do not invent results;' +
  ' rely on the tool outputs.'

/** Max tool-call round trips before we stop the agent loop, to bound cost. */
const MAX_AGENT_ITERATIONS = 8

const SETTINGS_KEY = 'chemthis.aiSettings'

function loadSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AiSettings>
      return {
        endpoint: parsed.endpoint || 'https://api.openai.com/v1',
        apiKey: parsed.apiKey || '',
        model: parsed.model || 'gpt-4o-mini',
        temperature: parsed.temperature ?? 0.7,
        maxTokens: parsed.maxTokens ?? 2048,
        agentMode: parsed.agentMode ?? false,
        includePageContext: parsed.includePageContext ?? false,
      }
    }
  } catch { /* ignore */ }
  return { endpoint: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 2048, agentMode: false, includePageContext: false }
}

export function getAiSettings(): AiSettings {
  return loadSettings()
}

export function saveAiSettings(s: AiSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch { /* ignore */ }
  // Keep the shared chat engine in sync so the next message uses the new
  // endpoint / model / agent-mode without requiring an app restart.
  agentChat.reloadSettings()
}

// ---------------------------------------------------------------------------
// Chat Engine
// ---------------------------------------------------------------------------

let _idCounter = 0
function nextId(): string {
  return `msg_${Date.now()}_${++_idCounter}`
}

export class AgentChat {
  private settings: AiSettings
  private _messages: ChatMessage[] = []
  private _abortController: AbortController | null = null
  private _onUpdate: (() => void) | null = null

  constructor() {
    this.settings = loadSettings()
  }

  /** Register a callback invoked whenever the message list changes. */
  set onMessagesChanged(cb: (() => void) | null) {
    this._onUpdate = cb
  }

  /** All messages (including system prompt at index 0). */
  get messages(): readonly ChatMessage[] {
    return this._messages
  }

  /** Reload settings from localStorage. */
  reloadSettings(): void {
    this.settings = loadSettings()
  }

  /** Clear conversation history (preserves system message). */
  clear(): void {
    this._messages = []
    this._onUpdate?.()
  }

  /** Abort any in-progress streaming request. */
  abort(): void {
    this._abortController?.abort()
    this._abortController = null
  }

  /** Send a user message and stream the assistant reply. */
  async send(userText: string, images?: string[], onStream?: StreamCallback): Promise<void> {
    // Optionally fold the current page (active viewer screenshot + data summary)
    // into this turn. Collected once, up front, so both the agent loop and the
    // streaming path below reuse the same merged text/images.
    let mergedText = userText
    let mergedImages: string[] = images && images.length ? [...images] : []
    if (this.settings.includePageContext) {
      try {
        const ctx = await collectPageContext()
        if (ctx) {
          if (ctx.images.length) mergedImages = mergedImages.concat(ctx.images)
          if (ctx.text) mergedText = (mergedText ? mergedText + '\n\n' + ctx.text : ctx.text)
        }
      } catch {
        /* best-effort; never block the user's message on a capture failure */
      }
    }

    if (!this.settings.apiKey && this.settings.endpoint.includes('openai.com')) {
      const err: ChatMessage = {
        id: nextId(),
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        error: 'API key not configured. Go to Preferences > AI to set your OpenAI API key.',
      }
      const userMsg: ChatMessage = {
        id: nextId(),
        role: 'user',
        content: mergedText,
        timestamp: Date.now() - 1,
        images: mergedImages.length ? mergedImages : undefined,
      }
      this._messages.push(userMsg, err)
      this._onUpdate?.()
      return
    }

    // Add user message
    const userMsg: ChatMessage = {
      id: nextId(),
      role: 'user',
      content: mergedText,
      timestamp: Date.now(),
      images: mergedImages.length ? mergedImages : undefined,
    }
    this._messages.push(userMsg)
    this._onUpdate?.()

    // Create streaming placeholder
    const assistantMsg: ChatMessage = {
      id: nextId(),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      streaming: true,
    }
    this._messages.push(assistantMsg)
    this._onUpdate?.()

    // Agent mode: run a tool-calling loop instead of a single streamed reply.
    if (this.settings.agentMode) {
      await this.runAgentLoop(mergedText, assistantMsg, mergedImages)
      return
    }

    // Build payload
    const payloadMessages = [
      { role: 'system' as const, content: DEFAULT_SYSTEM_PROMPT },
      ...this._messages
        .filter((m) => m.role !== 'system' && !m.streaming && !m.error)
        .slice(0, -1) // exclude the streaming placeholder
        .map((m) => m.role === 'user' && m.images?.length
          ? { role: 'user' as const, content: toApiContent(m.content, m.images) }
          : { role: m.role, content: m.content }),
      { role: 'user' as const, content: toApiContent(mergedText, mergedImages) },
    ]

    this._abortController = new AbortController()

    try {
      const url = `${this.settings.endpoint.replace(/\/$/, '')}/chat/completions`
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.settings.apiKey}`,
        },
        body: JSON.stringify({
          model: this.settings.model,
          messages: payloadMessages,
          temperature: this.settings.temperature,
          max_tokens: this.settings.maxTokens,
          stream: true,
        }),
        signal: this._abortController.signal,
      })

      if (!res.ok) {
        const errText = await res.text().catch(() => 'Unknown error')
        let errMsg = `API error ${res.status}`
        try {
          const j = JSON.parse(errText)
          if (j.error?.message) errMsg = j.error.message
        } catch { /* use raw */ }
        throw new Error(errMsg)
      }

      const reader = res.body?.getReader()
      if (!reader) throw new Error('No response body')

      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || !trimmed.startsWith('data: ')) continue
          const data = trimmed.slice(6)
          if (data === '[DONE]') continue
          try {
            const parsed = JSON.parse(data)
            const delta = parsed.choices?.[0]?.delta?.content
            if (delta) {
              assistantMsg.content += delta
              onStream?.(delta)
              this._onUpdate?.()
            }
          } catch { /* skip malformed chunks */ }
        }
      }
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        assistantMsg.content += '\n\n[Stopped]'
      } else {
        assistantMsg.error = e instanceof Error ? e.message : String(e)
      }
    } finally {
      assistantMsg.streaming = false
      this._abortController = null
      this._onUpdate?.()
    }
  }

  /**
   * Agent tool-calling loop (non-streaming). Sends the tool schemas with each
   * request; when the model returns `tool_calls` we execute them, append the
   * results as `tool` messages, and iterate until the model returns a plain
   * answer (or we hit MAX_AGENT_ITERATIONS). A running activity trace is shown
   * in the streaming placeholder so the user sees what the agent is doing.
   */
  private async runAgentLoop(userText: string, assistantMsg: ChatMessage, images?: string[]): Promise<void> {
    // Build the API message history (plain content only) + the new user turn.
    const apiMessages: Array<Record<string, unknown>> = [
      { role: 'system', content: AGENT_SYSTEM_PROMPT },
      ...this._messages
        .filter((m) => m.role !== 'system' && !m.streaming && !m.error && m.content)
        .slice(0, -1) // exclude the streaming placeholder
        .map((m) => m.role === 'user' && m.images?.length
          ? { role: 'user', content: toApiContent(m.content, m.images) }
          : { role: m.role, content: m.content }),
      { role: 'user', content: toApiContent(userText, images) },
    ]

    this._abortController = new AbortController()
    const url = `${this.settings.endpoint.replace(/\/$/, '')}/chat/completions`
    const trace: string[] = []
    const finalParts: string[] = []

    const renderPlaceholder = () => {
      const parts: string[] = []
      if (trace.length) parts.push(trace.join('\n'))
      if (finalParts.length) parts.push(finalParts.join(''))
      assistantMsg.content = parts.join('\n\n')
      this._onUpdate?.()
    }

    try {
      for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.settings.apiKey}`,
          },
          body: JSON.stringify({
            model: this.settings.model,
            messages: apiMessages,
            temperature: this.settings.temperature,
            max_tokens: this.settings.maxTokens,
            tools: TOOL_SCHEMAS,
            tool_choice: 'auto',
            stream: false,
          }),
          signal: this._abortController.signal,
        })

        if (!res.ok) {
          const errText = await res.text().catch(() => 'Unknown error')
          let errMsg = `API error ${res.status}`
          try {
            const j = JSON.parse(errText)
            if (j.error?.message) errMsg = j.error.message
          } catch { /* use raw */ }
          throw new Error(errMsg)
        }

        const data = await res.json()
        const choice = data.choices?.[0]
        const msg = choice?.message ?? {}
        const toolCalls = msg.tool_calls as
          | Array<{ id: string; function: { name: string; arguments: string } }>
          | undefined

        // No tool calls → this is the final answer.
        if (!toolCalls || toolCalls.length === 0) {
          if (msg.content) finalParts.push(String(msg.content))
          renderPlaceholder()
          return
        }

        // Record the assistant turn (must include tool_calls for the API).
        apiMessages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: toolCalls })

        // Execute each tool call and feed the result back.
        for (const tc of toolCalls) {
          let parsedArgs: Record<string, unknown> = {}
          try { parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {} } catch { /* keep {} */ }
          trace.push(`\u2699\ufe0f ${describeToolCall(tc.function.name, parsedArgs)}…`)
          renderPlaceholder()
          const result = await runTool(tc.function.name, parsedArgs)
          trace[trace.length - 1] = `${result.ok ? '\u2705' : '\u26a0\ufe0f'} ${describeToolCall(tc.function.name, parsedArgs)}`
          renderPlaceholder()
          apiMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(result),
          })
        }
      }

      // Exhausted the iteration budget without a final answer.
      finalParts.push('\n\n_(Reached the maximum number of tool steps.)_')
      renderPlaceholder()
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        finalParts.push('\n\n[Stopped]')
        renderPlaceholder()
      } else {
        assistantMsg.error = e instanceof Error ? e.message : String(e)
      }
    } finally {
      assistantMsg.streaming = false
      this._abortController = null
      this._onUpdate?.()
    }
  }
}

/** Singleton instance shared across the app. */
export const agentChat = new AgentChat()
