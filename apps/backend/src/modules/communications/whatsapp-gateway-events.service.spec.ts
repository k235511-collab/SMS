import { createHmac } from 'crypto'
import {
  nextLogStatus,
  verifyGatewaySignature,
  WhatsAppGatewayEventsService,
} from './whatsapp-gateway-events.service'
import type { GatewayEvent, WhatsAppGatewayClient } from './whatsapp-gateway.client'
import type { PrismaService } from '../../prisma/prisma.service'

function event(type: string, sessionId: string, data: Record<string, unknown> = {}, seq = '1'): GatewayEvent {
  return { id: `e-${seq}`, seq, event: type, sessionId, data, timestamp: '2026-11-29T10:00:00.000Z' }
}

function makeService() {
  const db = {
    whatsAppCampusConfig: { findUnique: jest.fn(), update: jest.fn() },
    communicationLog: { findUnique: jest.fn(), update: jest.fn() },
    whatsAppGatewayCursor: { findUnique: jest.fn(), upsert: jest.fn() },
    campus: { findUnique: jest.fn().mockResolvedValue({ name: 'Main Campus' }) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]) },
    notification: { createMany: jest.fn() },
  }
  const gateway = { isConfigured: jest.fn().mockReturnValue(true), listEvents: jest.fn() }
  const service = new WhatsAppGatewayEventsService(
    { unscopedClient: db } as unknown as PrismaService,
    gateway as unknown as WhatsAppGatewayClient,
  )
  return { service, db, gateway }
}

describe('verifyGatewaySignature', () => {
  const body = Buffer.from(JSON.stringify({ event: 'message.sent' }))
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

  it('accepts the gateway signature and rejects anything else', () => {
    expect(verifyGatewaySignature('s3cret', body, sign('s3cret'))).toBe(true)
    expect(verifyGatewaySignature('s3cret', body, sign('other'))).toBe(false)
    expect(verifyGatewaySignature('s3cret', Buffer.from('{}'), sign('s3cret'))).toBe(false)
    expect(verifyGatewaySignature('s3cret', body, undefined)).toBe(false)
    expect(verifyGatewaySignature('', body, sign(''))).toBe(false)
  })
})

describe('nextLogStatus', () => {
  it('only moves forward and accepts failure only before delivery', () => {
    expect(nextLogStatus('PENDING_MSG', 'SENT')).toBe('SENT')
    expect(nextLogStatus('SENT', 'READ')).toBe('READ')
    expect(nextLogStatus('READ', 'DELIVERED')).toBeNull()
    expect(nextLogStatus('SENT', 'SENT')).toBeNull()
    expect(nextLogStatus('PENDING_MSG', 'FAILED')).toBe('FAILED')
    expect(nextLogStatus('DELIVERED', 'FAILED')).toBeNull()
    expect(nextLogStatus('FAILED', 'SENT')).toBeNull()
  })
})

describe('WhatsAppGatewayEventsService', () => {
  it('marks the campus connected with its number', async () => {
    const { service, db } = makeService()
    db.whatsAppCampusConfig.findUnique.mockResolvedValue({ campusId: 'campus-1', schoolId: 'school-1', gatewayStatus: 'QR_PENDING' })

    await service.handleEvent(event('session.connected', 'campus-1', { phoneNumber: '923001234567', pushName: 'Demo School' }))

    expect(db.whatsAppCampusConfig.update).toHaveBeenCalledWith({
      where: { campusId: 'campus-1' },
      data: expect.objectContaining({ gatewayStatus: 'CONNECTED', gatewayPhoneNumber: '923001234567', isActive: true }),
    })
  })

  it('ignores session events for sessions SMS did not create', async () => {
    const { service, db } = makeService()
    db.whatsAppCampusConfig.findUnique.mockResolvedValue(null)
    await service.handleEvent(event('session.connected', 'test-campus-1'))
    expect(db.whatsAppCampusConfig.update).not.toHaveBeenCalled()
  })

  it('notifies admins when the phone unlinks WhatsApp, but not after an admin disconnect', async () => {
    const { service, db } = makeService()
    db.whatsAppCampusConfig.findUnique.mockResolvedValueOnce({ campusId: 'campus-1', schoolId: 'school-1', gatewayStatus: 'CONNECTED' })
    await service.handleEvent(event('session.logged_out', 'campus-1', { reason: 'logged_out_from_phone' }))

    expect(db.notification.createMany).toHaveBeenCalledTimes(1)
    const rows = db.notification.createMany.mock.calls[0][0].data
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ recipientId: 'admin-1', schoolId: 'school-1', type: 'WARNING' })

    db.whatsAppCampusConfig.findUnique.mockResolvedValueOnce({ campusId: 'campus-1', schoolId: 'school-1', gatewayStatus: 'LOGGED_OUT' })
    await service.handleEvent(event('session.logged_out', 'campus-1'))
    expect(db.notification.createMany).toHaveBeenCalledTimes(1)
  })

  it('moves a communication log forward by clientRef and records the failure reason', async () => {
    const { service, db } = makeService()
    db.communicationLog.findUnique.mockResolvedValue({ id: 'log-1', campusId: 'campus-1', status: 'PENDING_MSG', metadata: { provider: 'qr_gateway' } })

    await service.handleEvent(event('message.failed', 'campus-1', { clientRef: 'log-1', error: 'not_on_whatsapp' }))

    expect(db.communicationLog.update).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        metadata: expect.objectContaining({ provider: 'qr_gateway', error: 'not_on_whatsapp' }),
      }),
    })
  })

  it('ignores receipts for logs of another campus or out-of-order receipts', async () => {
    const { service, db } = makeService()
    db.communicationLog.findUnique.mockResolvedValueOnce({ id: 'log-1', campusId: 'campus-2', status: 'SENT', metadata: {} })
    await service.handleEvent(event('message.delivered', 'campus-1', { clientRef: 'log-1' }))
    db.communicationLog.findUnique.mockResolvedValueOnce({ id: 'log-1', campusId: 'campus-1', status: 'READ', metadata: {} })
    await service.handleEvent(event('message.delivered', 'campus-1', { clientRef: 'log-1' }))
    expect(db.communicationLog.update).not.toHaveBeenCalled()
  })

  it('advances the cursor only forward', async () => {
    const { service, db } = makeService()
    db.whatsAppGatewayCursor.findUnique.mockResolvedValue({ id: 'default', lastEventSeq: BigInt(10) })
    await service.advanceCursor('9')
    expect(db.whatsAppGatewayCursor.upsert).not.toHaveBeenCalled()
    await service.advanceCursor('11')
    expect(db.whatsAppGatewayCursor.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { lastEventSeq: BigInt(11) } }),
    )
  })

  it('catches up on missed events from the stored cursor', async () => {
    const { service, db, gateway } = makeService()
    db.whatsAppGatewayCursor.findUnique.mockResolvedValue({ id: 'default', lastEventSeq: BigInt(5) })
    db.communicationLog.findUnique.mockResolvedValue({ id: 'log-1', campusId: 'campus-1', status: 'PENDING_MSG', metadata: {} })
    gateway.listEvents
      .mockResolvedValueOnce({ events: [event('message.sent', 'campus-1', { clientRef: 'log-1' }, '6')], nextAfter: '6' })
      .mockResolvedValueOnce({ events: [], nextAfter: '6' })

    await expect(service.syncEvents(true)).resolves.toBe(1)
    expect(gateway.listEvents).toHaveBeenNthCalledWith(1, '5')
    expect(db.communicationLog.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SENT' }) }))
  })

  it('never throws from catch-up when the gateway is down', async () => {
    const { service, db, gateway } = makeService()
    db.whatsAppGatewayCursor.findUnique.mockResolvedValue(null)
    gateway.listEvents.mockRejectedValue(new Error('unreachable'))
    await expect(service.syncEvents(true)).resolves.toBe(0)
  })
})
