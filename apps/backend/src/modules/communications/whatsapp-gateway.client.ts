import { Injectable, Logger } from '@nestjs/common'

/**
 * HTTP client for the WhatsApp QR gateway service (separate repo: whatsapp-gateway).
 * The gateway session id is the SMS campus id: one linked WhatsApp number per campus.
 */

export type GatewaySessionStatus = 'STARTING' | 'QR_PENDING' | 'CONNECTED' | 'DISCONNECTED' | 'LOGGED_OUT'

export interface GatewaySession {
  id: string
  status: GatewaySessionStatus
  phoneNumber: string | null
  pushName: string | null
  lastConnectedAt: string | null
  lastDisconnectReason: string | null
  dailySentCount: number
}

export interface GatewayQr {
  status: GatewaySessionStatus
  qr: string | null
  expiresAt: string | null
}

export interface GatewaySendItem {
  to: string
  text: string
  /** Idempotency key: SMS passes the CommunicationLog id. */
  clientRef: string
}

export interface GatewayMessage {
  messageId: string
  clientRef: string | null
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'
  error: string | null
  duplicate?: boolean
}

export interface GatewayEvent {
  id: string
  seq: string | null
  event: string
  sessionId: string
  data: Record<string, unknown>
  timestamp: string
}

/** A failed gateway call. `code` is the gateway's error code (e.g. session_not_connected) or a network code. */
export class WhatsAppGatewayError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number | null,
  ) {
    super(message)
    this.name = 'WhatsAppGatewayError'
  }
}

const BULK_CHUNK = 500
const DEFAULT_TIMEOUT_MS = 15_000

@Injectable()
export class WhatsAppGatewayClient {
  private readonly logger = new Logger(WhatsAppGatewayClient.name)

  private get baseUrl() {
    return (process.env.WHATSAPP_GATEWAY_URL || '').trim().replace(/\/+$/, '')
  }

  private get apiKey() {
    return (process.env.WHATSAPP_GATEWAY_API_KEY || '').trim()
  }

  /** True when the gateway URL, API key and webhook secret are all configured. */
  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && (process.env.WHATSAPP_GATEWAY_WEBHOOK_SECRET || '').trim())
  }

  startSession(sessionId: string) {
    return this.request<GatewaySession>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/start`)
  }

  /** Returns null when the gateway has no such session. */
  async getSession(sessionId: string): Promise<GatewaySession | null> {
    try {
      return await this.request<GatewaySession>('GET', `/v1/sessions/${encodeURIComponent(sessionId)}`)
    } catch (error) {
      if (error instanceof WhatsAppGatewayError && error.status === 404) return null
      throw error
    }
  }

  getQr(sessionId: string) {
    return this.request<GatewayQr>('GET', `/v1/sessions/${encodeURIComponent(sessionId)}/qr`)
  }

  logout(sessionId: string) {
    return this.request<GatewaySession>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/logout`)
  }

  /** Queues messages in chunks of 500. Retries are safe: clientRef makes the gateway ignore repeats. */
  async sendBulk(sessionId: string, items: GatewaySendItem[]): Promise<GatewayMessage[]> {
    const results: GatewayMessage[] = []
    for (let i = 0; i < items.length; i += BULK_CHUNK) {
      const chunk = items.slice(i, i + BULK_CHUNK)
      const response = await this.request<{ messages: GatewayMessage[] }>(
        'POST',
        `/v1/sessions/${encodeURIComponent(sessionId)}/messages/bulk`,
        { messages: chunk },
      )
      results.push(...response.messages)
    }
    return results
  }

  listEvents(after: string | null, limit = 500) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (after && after !== '0') query.set('after', after)
    return this.request<{ events: GatewayEvent[]; nextAfter: string | null }>('GET', `/v1/events?${query}`)
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.baseUrl || !this.apiKey) {
      throw new WhatsAppGatewayError('WhatsApp gateway is not configured', 'gateway_not_configured', null)
    }

    const controller = new AbortController()
    const timeoutMs = Number(process.env.WHATSAPP_GATEWAY_TIMEOUT_MS || DEFAULT_TIMEOUT_MS)
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'x-api-key': this.apiKey,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
      const payload = (await response.json().catch(() => null)) as
        | (T & { error?: string; message?: string })
        | null
      if (!response.ok) {
        throw new WhatsAppGatewayError(
          payload?.message || `WhatsApp gateway responded ${response.status}`,
          payload?.error || `http_${response.status}`,
          response.status,
        )
      }
      return payload as T
    } catch (error: any) {
      if (error instanceof WhatsAppGatewayError) throw error
      if (error?.name === 'AbortError') {
        throw new WhatsAppGatewayError(`WhatsApp gateway timed out after ${timeoutMs}ms`, 'gateway_timeout', null)
      }
      this.logger.warn(`WhatsApp gateway unreachable: ${error?.message}`)
      throw new WhatsAppGatewayError('WhatsApp gateway is unreachable', 'gateway_unreachable', null)
    } finally {
      clearTimeout(timeout)
    }
  }
}
