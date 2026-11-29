import { BadRequestException } from '@nestjs/common'
import { WhatsappService } from './whatsapp.service'
import { WhatsAppGatewayError, type WhatsAppGatewayClient } from './whatsapp-gateway.client'
import type { WhatsAppGatewayEventsService } from './whatsapp-gateway-events.service'
import type { PrismaService } from '../../prisma/prisma.service'

const connectedConfig = {
  id: 'cfg-1',
  schoolId: 'school-1',
  campusId: 'campus-1',
  providerMode: 'QR_GATEWAY',
  isActive: true,
  gatewayStatus: 'CONNECTED',
  accessToken: null,
}

function makeService(config: Record<string, unknown> | null = connectedConfig) {
  let logCounter = 0
  const prisma = {
    whatsAppCampusConfig: {
      findFirst: jest.fn().mockResolvedValue(config),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    whatsAppTriggerRule: { findUnique: jest.fn().mockResolvedValue(null) },
    school: {
      findFirst: jest.fn().mockResolvedValue({ name: 'Demo School', isActive: true, subscriptionExpiresAt: null }),
    },
    campus: { findFirst: jest.fn().mockResolvedValue({ name: 'Main Campus' }) },
    student: { findMany: jest.fn() },
    communicationLog: {
      create: jest.fn().mockImplementation(async ({ data }) => ({ id: `log-${++logCounter}`, ...data })),
      update: jest.fn(),
    },
  }
  const gateway = {
    isConfigured: jest.fn().mockReturnValue(true),
    sendBulk: jest.fn().mockImplementation(async (_session: string, items: Array<{ clientRef: string }>) =>
      items.map((item) => ({ messageId: `gw-${item.clientRef}`, clientRef: item.clientRef, status: 'QUEUED', error: null })),
    ),
  }
  const events = { syncEvents: jest.fn() }
  const service = new WhatsappService(
    prisma as unknown as PrismaService,
    gateway as unknown as WhatsAppGatewayClient,
    events as unknown as WhatsAppGatewayEventsService,
  )
  return { service, prisma, gateway }
}

describe('WhatsappService with the QR gateway', () => {
  it('logs messages as pending and hands them to the gateway in one call, keyed by log id', async () => {
    const { service, prisma, gateway } = makeService()

    const result = await service.sendMany('school-1', 'campus-1', [
      { to: '03001234567', message: 'Ali was absent today' },
      { to: '0300-765-4321', message: 'Sara was absent today' },
      { to: 'not a number', message: 'Bilal was absent today' },
    ])

    expect(result).toEqual({ sent: 2, skipped: 1 })
    const created = prisma.communicationLog.create.mock.calls.map(([arg]) => arg.data)
    expect(created.map((d) => d.status)).toEqual(['PENDING_MSG', 'PENDING_MSG', 'FAILED'])
    expect(created[0]).toMatchObject({ channel: 'WHATSAPP', recipient: '923001234567', campusId: 'campus-1' })

    expect(gateway.sendBulk).toHaveBeenCalledTimes(1)
    expect(gateway.sendBulk).toHaveBeenCalledWith('campus-1', [
      { to: '923001234567', text: 'Ali was absent today', clientRef: 'log-1' },
      { to: '923007654321', text: 'Sara was absent today', clientRef: 'log-2' },
    ])
    expect(prisma.whatsAppCampusConfig.update).toHaveBeenCalledWith({
      where: { campusId: 'campus-1' },
      data: { messagesSentThisMonth: { increment: 2 } },
    })
  })

  it('marks messages failed and the campus disconnected when the gateway says it is not linked', async () => {
    const { service, prisma, gateway } = makeService()
    gateway.sendBulk.mockRejectedValue(new WhatsAppGatewayError('Session is LOGGED_OUT', 'session_not_connected', 409))

    const result = await service.sendMany('school-1', 'campus-1', [{ to: '03001234567', message: 'hi' }])

    expect(result).toEqual({ sent: 0, skipped: 1 })
    expect(prisma.communicationLog.update).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { status: 'FAILED', metadata: { provider: 'qr_gateway', error: 'whatsapp_not_connected' } },
    })
    expect(prisma.whatsAppCampusConfig.update).toHaveBeenCalledWith({
      where: { campusId: 'campus-1' },
      data: { gatewayStatus: 'DISCONNECTED' },
    })
  })

  it('does nothing for a campus that never linked WhatsApp', async () => {
    const { service, prisma, gateway } = makeService(null)
    const result = await service.sendMany('school-1', 'campus-1', [{ to: '03001234567', message: 'hi' }])
    expect(result).toEqual({ sent: 0, skipped: 1 })
    expect(prisma.communicationLog.create).not.toHaveBeenCalled()
    expect(gateway.sendBulk).not.toHaveBeenCalled()
  })

  it('does not send for a school whose plan has expired', async () => {
    const { service, prisma, gateway } = makeService()
    prisma.school.findFirst.mockResolvedValue({ name: 'Demo', isActive: true, subscriptionExpiresAt: new Date('2020-01-01') })

    const result = await service.sendMany('school-1', 'campus-1', [{ to: '03001234567', message: 'hi' }])

    expect(result).toEqual({ sent: 0, skipped: 1 })
    expect(prisma.communicationLog.create.mock.calls[0][0].data).toMatchObject({
      status: 'FAILED',
      metadata: { provider: 'qr_gateway', error: 'school_inactive' },
    })
    expect(gateway.sendBulk).not.toHaveBeenCalled()
  })

  it('logs but does not send while the campus is not currently connected', async () => {
    const { service, prisma, gateway } = makeService({ ...connectedConfig, gatewayStatus: 'LOGGED_OUT' })
    const result = await service.sendMany('school-1', 'campus-1', [{ to: '03001234567', message: 'hi' }])
    expect(result).toEqual({ sent: 0, skipped: 1 })
    expect(prisma.communicationLog.create.mock.calls[0][0].data.metadata).toEqual({
      provider: 'qr_gateway',
      error: 'whatsapp_not_connected',
    })
    expect(gateway.sendBulk).not.toHaveBeenCalled()
  })

  it('keeps using the Meta path for campuses configured for it', async () => {
    const { service, gateway } = makeService({ ...connectedConfig, providerMode: 'CENTRAL_WABA' })
    const sendSpy = jest.spyOn(service, 'send').mockResolvedValue({ success: true, logId: 'meta-log' })

    const result = await service.sendMany('school-1', 'campus-1', [
      { to: '03001234567', message: 'a' },
      { to: '03001234568', message: 'b' },
    ])

    expect(result).toEqual({ sent: 2, skipped: 0 })
    expect(sendSpy).toHaveBeenCalledTimes(2)
    expect(gateway.sendBulk).not.toHaveBeenCalled()
  })

  it('tells the admin to connect when sending a single message from an unlinked campus', async () => {
    const { service } = makeService(null)
    await expect(service.send('school-1', { to: '03001234567', message: 'hi' }, undefined, 'campus-1')).rejects.toThrow(
      BadRequestException,
    )
  })

  it('sends all absent alerts for a register in a single gateway call', async () => {
    const { service, prisma, gateway } = makeService()
    prisma.student.findMany.mockResolvedValue([
      { id: 's1', firstName: 'Ali', lastName: 'Khan', phone: '03001234567', class: { name: '5' }, section: { name: 'A' } },
      { id: 's2', firstName: 'Sara', lastName: 'Ahmed', phone: '03007654321', class: { name: '5' }, section: { name: 'A' } },
    ])

    await service.processAbsentTriggers(
      'school-1',
      'campus-1',
      [
        { studentId: 's1', status: 'ABSENT' },
        { studentId: 's2', status: 'ABSENT' },
        { studentId: 's3', status: 'PRESENT' },
      ],
      '2026-11-29',
    )

    expect(gateway.sendBulk).toHaveBeenCalledTimes(1)
    const sent = gateway.sendBulk.mock.calls[0][1]
    expect(sent).toHaveLength(2)
    expect(sent[0].text).toContain('Ali Khan')
  })

  it('never sends the Meta access token to the browser', async () => {
    const { service } = makeService({ ...connectedConfig, providerMode: 'CENTRAL_WABA', accessToken: 'secret-token' })
    const view = await service.getCampusConfigForClient('school-1', 'campus-1')
    expect(view).toMatchObject({ accessToken: '', hasAccessToken: true })
    expect(JSON.stringify(view)).not.toContain('secret-token')
  })
})
