import { WhatsAppGatewayClient, WhatsAppGatewayError } from './whatsapp-gateway.client'

describe('WhatsAppGatewayClient', () => {
  const env = { ...process.env }
  let fetchMock: jest.Mock
  let client: WhatsAppGatewayClient

  const jsonResponse = (status: number, body: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response

  beforeEach(() => {
    process.env.WHATSAPP_GATEWAY_URL = 'http://gateway.test/'
    process.env.WHATSAPP_GATEWAY_API_KEY = 'test-key'
    process.env.WHATSAPP_GATEWAY_WEBHOOK_SECRET = 'test-secret'
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
    client = new WhatsAppGatewayClient()
  })

  afterEach(() => {
    process.env = { ...env }
  })

  it('is configured only when URL, API key and webhook secret are all set', () => {
    expect(client.isConfigured()).toBe(true)
    delete process.env.WHATSAPP_GATEWAY_WEBHOOK_SECRET
    expect(client.isConfigured()).toBe(false)
  })

  it('sends the API key and uses the campus id as the session id', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: 'campus 1', status: 'STARTING' }))
    await client.startSession('campus 1')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://gateway.test/v1/sessions/campus%201/start')
    expect(init.method).toBe('POST')
    expect(init.headers['x-api-key']).toBe('test-key')
  })

  it('splits bulk sends into chunks of 500 and returns every result', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { messages } = JSON.parse(String(init.body))
      return jsonResponse(202, {
        messages: messages.map((m: { clientRef: string }) => ({ messageId: `m-${m.clientRef}`, clientRef: m.clientRef, status: 'QUEUED' })),
      })
    })
    const items = Array.from({ length: 1201 }, (_, i) => ({ to: '923001234567', text: 'hi', clientRef: `log-${i}` }))

    const results = await client.sendBulk('campus-1', items)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).messages).toHaveLength(201)
    expect(results).toHaveLength(1201)
    expect(results[1200].clientRef).toBe('log-1200')
  })

  it('maps gateway error responses to their error code and status', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(409, { error: 'session_not_connected', message: 'Session is QR_PENDING; link WhatsApp first' }),
    )
    await expect(client.sendBulk('campus-1', [{ to: '923001234567', text: 'hi', clientRef: 'x' }])).rejects.toMatchObject({
      code: 'session_not_connected',
      status: 409,
    })
  })

  it('returns null for an unknown session instead of throwing', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: 'not_found', message: 'Session not found' }))
    await expect(client.getSession('missing')).resolves.toBeNull()
  })

  it('reports an unreachable gateway with a clear code', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const error = await client.getQr('campus-1').catch((e) => e)
    expect(error).toBeInstanceOf(WhatsAppGatewayError)
    expect(error.code).toBe('gateway_unreachable')
  })

  it('refuses to call the gateway when it is not configured', async () => {
    delete process.env.WHATSAPP_GATEWAY_URL
    await expect(client.getQr('campus-1')).rejects.toMatchObject({ code: 'gateway_not_configured' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('pages events from a cursor', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { events: [], nextAfter: '41' }))
    await client.listEvents('41')
    expect(fetchMock.mock.calls[0][0]).toBe('http://gateway.test/v1/events?limit=500&after=41')
  })
})
