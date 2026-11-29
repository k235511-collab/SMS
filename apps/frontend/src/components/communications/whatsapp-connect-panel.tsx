'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, QrCode, RefreshCw, Send, Smartphone, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { communicationsService, type WhatsAppConnection } from '@/services/communications.service'
import { validatePakistaniPhone } from './phone-utils'
import { CONNECTION_STATUS_UI, describeConnectionReason, formatWhatsAppNumber } from './whatsapp-connection'

const POLL_MS = 2000
const LINKING_STATES = new Set(['STARTING', 'QR_PENDING'])

interface WhatsAppConnectPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  campusName?: string
  /** Called whenever the connection state changes, so the page can update its badge. */
  onConnectionChange?: (connection: WhatsAppConnection) => void
}

export function WhatsAppConnectPanel({ open, onOpenChange, campusName, onConnectionChange }: WhatsAppConnectPanelProps) {
  const [connection, setConnection] = useState<WhatsAppConnection | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<'connect' | 'disconnect' | 'test' | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [testNumber, setTestNumber] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const onChangeRef = useRef(onConnectionChange)
  onChangeRef.current = onConnectionChange

  const apply = useCallback((next: WhatsAppConnection | undefined) => {
    if (!next) return
    setConnection(next)
    onChangeRef.current?.(next)
  }, [])

  const refresh = useCallback(async () => {
    const response = await communicationsService.getWhatsAppConnection()
    if (response.success) apply(response.data)
    return response
  }, [apply])

  // Load when opened.
  useEffect(() => {
    if (!open) return
    setLoading(true)
    refresh().finally(() => setLoading(false))
  }, [open, refresh])

  // Poll while a QR is being shown or the link is being set up.
  const linking = !!connection && LINKING_STATES.has(connection.status)
  useEffect(() => {
    if (!open || !linking) return
    const timer = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(timer)
  }, [open, linking, refresh])

  // Countdown for the QR.
  useEffect(() => {
    if (!open || !connection?.qrExpiresAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open, connection?.qrExpiresAt])

  // Celebrate the moment linking completes.
  const previousStatus = useRef<string | null>(null)
  useEffect(() => {
    const status = connection?.status ?? null
    if (previousStatus.current && LINKING_STATES.has(previousStatus.current) && status === 'CONNECTED') {
      toast.success('WhatsApp connected')
    }
    previousStatus.current = status
  }, [connection?.status])

  const connect = async () => {
    setBusy('connect')
    const response = await communicationsService.connectWhatsApp()
    setBusy(null)
    if (response.success) apply(response.data)
    else toast.error(response.message || 'Could not start WhatsApp linking')
  }

  const disconnect = async () => {
    setBusy('disconnect')
    const response = await communicationsService.disconnectWhatsApp()
    setBusy(null)
    setConfirmDisconnect(false)
    if (response.success) {
      apply(response.data)
      toast.success('WhatsApp disconnected for this campus')
    } else {
      toast.error(response.message || 'Could not disconnect WhatsApp')
    }
  }

  const testCheck = validatePakistaniPhone(testNumber)
  const sendTest = async () => {
    if (!testCheck.isValid) return
    setBusy('test')
    const response = await communicationsService.sendWhatsAppTest(testCheck.normalized || testNumber)
    setBusy(null)
    if (response.success && response.data?.success) {
      toast.success('Test message queued. It should arrive within a few seconds.')
    } else {
      toast.error(response.message || response.data?.error || 'Could not send the test message')
    }
  }

  const status = connection?.status ?? 'NOT_CONNECTED'
  const statusUi = CONNECTION_STATUS_UI[status]
  const secondsLeft = connection?.qrExpiresAt
    ? Math.max(0, Math.round((new Date(connection.qrExpiresAt).getTime() - now) / 1000))
    : null
  const needsAttention = status === 'DISCONNECTED' || status === 'LOGGED_OUT'

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between gap-3 pr-6">
              <DialogTitle>WhatsApp for {campusName || 'this campus'}</DialogTitle>
              {connection ? <Badge variant={statusUi.variant}>{statusUi.label}</Badge> : null}
            </div>
            <DialogDescription>
              Parents receive attendance alerts, fee reminders and announcements from this campus&apos;s own WhatsApp number.
            </DialogDescription>
          </DialogHeader>

          {loading && !connection ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking connection…
            </div>
          ) : connection && !connection.available ? (
            <Notice tone="warning" title="Not available yet">
              WhatsApp QR connection isn&apos;t set up on this server. Please contact support.
            </Notice>
          ) : connection?.mode === 'META' ? (
            <Notice tone="info" title="Using the official WhatsApp Business API">
              This campus is set up with the official API. Contact support to switch it to QR linking.
            </Notice>
          ) : (
            <div className="space-y-4">
              {connection && !connection.gatewayReachable ? (
                <Notice tone="warning" title="Messaging service unreachable">
                  Showing the last known status. Messages will be retried once it&apos;s back.
                </Notice>
              ) : null}

              {status === 'NOT_CONNECTED' ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-primary-100 bg-primary-50/60 p-4 text-sm">
                    <p className="font-medium">Before you connect</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                      <li>Use a dedicated school number, not someone&apos;s personal WhatsApp.</li>
                      <li>Only message parents who expect to hear from the school.</li>
                      <li>WhatsApp can restrict numbers that send spam-like messages.</li>
                    </ul>
                  </div>
                  <Button className="w-full" onClick={connect} disabled={busy === 'connect'}>
                    {busy === 'connect' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <QrCode className="mr-2 h-4 w-4" />}
                    Connect WhatsApp
                  </Button>
                </div>
              ) : null}

              {status === 'STARTING' ? (
                <div className="flex flex-col items-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  Preparing the QR code…
                </div>
              ) : null}

              {status === 'QR_PENDING' ? (
                <div className="grid gap-4 sm:grid-cols-[auto,1fr] sm:items-start">
                  <div className="flex flex-col items-center gap-2">
                    {connection?.qr ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={connection.qr}
                        alt="WhatsApp QR code"
                        className="h-56 w-56 rounded-lg border bg-white p-2"
                      />
                    ) : (
                      <div className="flex h-56 w-56 items-center justify-center rounded-lg border text-sm text-muted-foreground">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> New code…
                      </div>
                    )}
                    {secondsLeft !== null && connection?.qr ? (
                      <p className="text-xs text-muted-foreground">
                        {secondsLeft > 0 ? `Refreshes in ${secondsLeft}s` : 'Refreshing…'}
                      </p>
                    ) : null}
                  </div>
                  <ol className="space-y-2 text-sm">
                    <Step n={1}>Open WhatsApp on the school phone.</Step>
                    <Step n={2}>
                      Tap <b>Settings</b> (iPhone) or <b>⋮</b> (Android), then <b>Linked devices</b>.
                    </Step>
                    <Step n={3}>
                      Tap <b>Link a device</b> and point the phone at this code.
                    </Step>
                    <li className="pt-1 text-xs text-muted-foreground">Keep this window open. It updates by itself.</li>
                  </ol>
                </div>
              ) : null}

              {status === 'CONNECTED' && connection ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-3 rounded-lg border border-success-500/30 bg-success-50 p-4">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 text-success-700" />
                    <div className="text-sm">
                      <p className="font-medium text-success-700">Connected</p>
                      <p className="text-foreground">
                        {formatWhatsAppNumber(connection.phoneNumber)}
                        {connection.pushName ? ` · ${connection.pushName}` : ''}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {connection.connectedAt ? `Since ${new Date(connection.connectedAt).toLocaleString()}` : null}
                        {connection.messagesToday !== null ? ` · ${connection.messagesToday} sent today` : null}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="wa-test-number">Send a test message</Label>
                    <div className="flex gap-2">
                      <Input
                        id="wa-test-number"
                        placeholder="03XXXXXXXXX"
                        value={testNumber}
                        onChange={(e) => setTestNumber(e.target.value)}
                      />
                      <Button onClick={sendTest} disabled={!testCheck.isValid || busy === 'test'}>
                        {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        <span className="ml-2 hidden sm:inline">Send</span>
                      </Button>
                    </div>
                    {testNumber && !testCheck.isValid ? (
                      <p className="text-xs text-danger-700">{testCheck.reason}</p>
                    ) : null}
                  </div>

                  <Button variant="outline" className="w-full" onClick={() => setConfirmDisconnect(true)}>
                    <Unplug className="mr-2 h-4 w-4" /> Disconnect
                  </Button>
                </div>
              ) : null}

              {needsAttention ? (
                <div className="space-y-4">
                  <Notice tone="danger" title={status === 'LOGGED_OUT' ? 'WhatsApp is disconnected' : 'WhatsApp needs attention'}>
                    {describeConnectionReason(connection?.lastReason) ??
                      'Parents are not receiving messages from this campus right now.'}
                  </Notice>
                  <Button className="w-full" onClick={connect} disabled={busy === 'connect'}>
                    {busy === 'connect' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                    Reconnect with a new QR
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title="Disconnect WhatsApp?"
        description="Parents will stop receiving messages from this campus until someone scans the QR again."
        confirmLabel="Disconnect"
        variant="danger"
        loading={busy === 'disconnect'}
        onConfirm={disconnect}
      />
    </>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-600 text-xs font-semibold text-primary-foreground">
        {n}
      </span>
      <span>{children}</span>
    </li>
  )
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: 'info' | 'warning' | 'danger'
  title: string
  children: React.ReactNode
}) {
  const styles = {
    info: 'border-primary-100 bg-primary-50/60 text-foreground',
    warning: 'border-warning-500/30 bg-warning-50 text-warning-700',
    danger: 'border-danger-500/30 bg-danger-50 text-danger-700',
  }[tone]
  const Icon = tone === 'info' ? Smartphone : AlertTriangle
  return (
    <div className={`flex items-start gap-3 rounded-lg border p-4 text-sm ${styles}`}>
      <Icon className="mt-0.5 h-5 w-5 shrink-0" />
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 opacity-90">{children}</p>
      </div>
    </div>
  )
}
