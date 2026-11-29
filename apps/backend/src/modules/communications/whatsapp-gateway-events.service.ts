import { createHmac, timingSafeEqual } from 'crypto'
import { Injectable, Logger } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { WhatsAppGatewayClient, type GatewayEvent } from './whatsapp-gateway.client'

type LogStatus = 'PENDING_MSG' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'

const STATUS_RANK: Record<LogStatus, number> = { PENDING_MSG: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: -1 }

const MESSAGE_EVENT_STATUS: Record<string, LogStatus> = {
  'message.sent': 'SENT',
  'message.delivered': 'DELIVERED',
  'message.read': 'READ',
  'message.failed': 'FAILED',
}

const CURSOR_ID = 'default'
const SYNC_THROTTLE_MS = 30_000
const SYNC_MAX_PAGES = 20
/** Roles told when a campus's WhatsApp gets unlinked. */
const ADMIN_ROLE_SLUGS = ['super_admin', 'admin', 'principal']

/**
 * Forward-only status change for a CommunicationLog. Receipts can arrive out of
 * order or twice; FAILED is only accepted before delivery.
 */
export function nextLogStatus(current: LogStatus, incoming: LogStatus): LogStatus | null {
  if (current === 'FAILED') return null
  if (incoming === 'FAILED') return current === 'PENDING_MSG' || current === 'SENT' ? 'FAILED' : null
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : null
}

/** Checks the gateway's `x-signature: sha256=<hex HMAC of the raw body>` header. */
export function verifyGatewaySignature(secret: string, rawBody: Buffer | string, header: unknown): boolean {
  if (!secret || typeof header !== 'string') return false
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
  const a = Buffer.from(expected)
  const b = Buffer.from(header)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Applies WhatsApp gateway events (from the webhook or from catch-up) to SMS data.
 * Events have no tenant/request context, so this uses the unscoped Prisma client
 * and always scopes queries itself (by campusId / log id from the gateway).
 */
@Injectable()
export class WhatsAppGatewayEventsService {
  private readonly logger = new Logger(WhatsAppGatewayEventsService.name)
  private lastSyncAt = 0
  private syncing: Promise<number> | null = null

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: WhatsAppGatewayClient,
  ) {}

  private get db() {
    return this.prisma.unscopedClient
  }

  async handleEvent(event: GatewayEvent): Promise<void> {
    if (event.event.startsWith('session.')) return this.handleSessionEvent(event)
    const status = MESSAGE_EVENT_STATUS[event.event]
    if (status) return this.handleMessageEvent(event, status)
  }

  /** Remembers the highest event seq seen, so catch-up starts after it. */
  async advanceCursor(seq: string | null | undefined): Promise<void> {
    if (!seq || !/^\d+$/.test(seq)) return
    const value = BigInt(seq)
    const cursor = await this.db.whatsAppGatewayCursor.findUnique({ where: { id: CURSOR_ID } })
    if (cursor && cursor.lastEventSeq >= value) return
    await this.db.whatsAppGatewayCursor.upsert({
      where: { id: CURSOR_ID },
      create: { id: CURSOR_ID, lastEventSeq: value },
      update: { lastEventSeq: value },
    })
  }

  /**
   * Pulls events missed while SMS was down (GET /v1/events?after=cursor) and applies them.
   * Throttled; safe to call from request handlers. Never throws.
   */
  syncEvents(force = false): Promise<number> {
    if (!this.gateway.isConfigured()) return Promise.resolve(0)
    if (this.syncing) return this.syncing
    if (!force && Date.now() - this.lastSyncAt < SYNC_THROTTLE_MS) return Promise.resolve(0)
    this.lastSyncAt = Date.now()
    this.syncing = this.runSync()
      .catch((error) => {
        this.logger.warn(`WhatsApp event catch-up failed: ${error?.message}`)
        return 0
      })
      .finally(() => {
        this.syncing = null
      })
    return this.syncing
  }

  private async runSync(): Promise<number> {
    const cursor = await this.db.whatsAppGatewayCursor.findUnique({ where: { id: CURSOR_ID } })
    let after = cursor ? cursor.lastEventSeq.toString() : null
    let applied = 0
    for (let page = 0; page < SYNC_MAX_PAGES; page++) {
      const { events, nextAfter } = await this.gateway.listEvents(after)
      if (events.length === 0) break
      for (const event of events) {
        await this.handleEvent(event)
        applied += 1
      }
      after = nextAfter
      await this.advanceCursor(nextAfter)
    }
    return applied
  }

  private async handleSessionEvent(event: GatewayEvent) {
    const campusId = event.sessionId
    const config = await this.db.whatsAppCampusConfig.findUnique({ where: { campusId } })
    if (!config) return // not a session SMS created (e.g. a dev test session)

    const data = event.data || {}
    const reason = typeof data.reason === 'string' ? data.reason : null
    switch (event.event) {
      case 'session.qr':
        if (config.gatewayStatus !== 'CONNECTED') {
          await this.db.whatsAppCampusConfig.update({ where: { campusId }, data: { gatewayStatus: 'QR_PENDING' } })
        }
        return
      case 'session.connected':
        await this.db.whatsAppCampusConfig.update({
          where: { campusId },
          data: {
            gatewayStatus: 'CONNECTED',
            gatewayPhoneNumber: typeof data.phoneNumber === 'string' ? data.phoneNumber : null,
            gatewayPushName: typeof data.pushName === 'string' ? data.pushName : null,
            gatewayConnectedAt: new Date(event.timestamp),
            gatewayLastReason: null,
            isActive: true,
          },
        })
        return
      case 'session.disconnected':
        await this.db.whatsAppCampusConfig.update({
          where: { campusId },
          data: { gatewayStatus: 'DISCONNECTED', gatewayLastReason: reason },
        })
        return
      case 'session.logged_out':
        await this.db.whatsAppCampusConfig.update({
          where: { campusId },
          data: { gatewayStatus: 'LOGGED_OUT', gatewayLastReason: reason ?? 'logged_out_from_phone' },
        })
        // Only tell admins if it was unlinked from the phone, not by an admin clicking Disconnect.
        if (config.gatewayStatus !== 'LOGGED_OUT') await this.notifyAdmins(config.schoolId, campusId)
        return
    }
  }

  private async handleMessageEvent(event: GatewayEvent, incoming: LogStatus) {
    const logId = typeof event.data?.clientRef === 'string' ? event.data.clientRef : null
    if (!logId) return
    const log = await this.db.communicationLog.findUnique({ where: { id: logId } })
    if (!log || log.campusId !== event.sessionId) return

    const next = nextLogStatus(log.status as LogStatus, incoming)
    if (!next) return
    const metadata = (log.metadata && typeof log.metadata === 'object' ? log.metadata : {}) as Record<string, unknown>
    await this.db.communicationLog.update({
      where: { id: logId },
      data: {
        status: next,
        ...(next === 'SENT' ? { sentAt: new Date(event.timestamp) } : {}),
        metadata: {
          ...metadata,
          ...(event.data.waMessageId ? { waMessageId: event.data.waMessageId } : {}),
          ...(next === 'FAILED' ? { error: event.data.error ?? 'send_failed' } : {}),
          [`${next.toLowerCase()}At`]: event.timestamp,
        },
      },
    })
  }

  private async notifyAdmins(schoolId: string, campusId: string) {
    const campus = await this.db.campus.findUnique({ where: { id: campusId }, select: { name: true } })
    const admins = await this.db.user.findMany({
      where: {
        schoolId,
        isActive: true,
        role: { slug: { in: ADMIN_ROLE_SLUGS } },
        OR: [{ campusId: null }, { campusId }],
      },
      select: { id: true },
    })
    if (admins.length === 0) return
    await this.db.notification.createMany({
      data: admins.map(({ id }) => ({
        title: 'WhatsApp disconnected',
        message: `WhatsApp was unlinked for ${campus?.name ?? 'a campus'}. Parents won't get messages until an admin scans the QR again in Communications.`,
        type: 'WARNING' as const,
        link: '/dashboard/communications',
        recipientId: id,
        schoolId,
      })),
    })
    this.logger.warn(`WhatsApp logged out for campus ${campusId}; notified ${admins.length} admin(s)`)
  }
}
