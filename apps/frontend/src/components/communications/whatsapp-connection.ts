import type { WhatsAppConnectionStatus } from '@/services/communications.service'

type BadgeVariant = 'success' | 'warning' | 'danger' | 'secondary'

/** Short label + badge colour for a campus's WhatsApp link. */
export const CONNECTION_STATUS_UI: Record<WhatsAppConnectionStatus, { label: string; variant: BadgeVariant }> = {
  NOT_CONNECTED: { label: 'Not connected', variant: 'secondary' },
  STARTING: { label: 'Linking…', variant: 'warning' },
  QR_PENDING: { label: 'Waiting for scan', variant: 'warning' },
  CONNECTED: { label: 'Connected', variant: 'success' },
  DISCONNECTED: { label: 'Needs attention', variant: 'danger' },
  LOGGED_OUT: { label: 'Disconnected', variant: 'danger' },
}

/** Why a campus's WhatsApp stopped working, in plain words. */
const CONNECTION_REASONS: Record<string, string> = {
  logged_out_from_phone: 'WhatsApp was unlinked from the phone (Linked devices).',
  disconnected_by_admin: 'An admin disconnected WhatsApp for this campus.',
  logged_out_by_api: 'WhatsApp was disconnected for this campus.',
  qr_timeout: 'The QR code expired before it was scanned.',
  forbidden: 'WhatsApp has restricted this number. Stop sending from it and contact support.',
  replaced: 'This WhatsApp number was linked somewhere else.',
  connection_lost: 'The connection to WhatsApp was lost. Retrying automatically.',
  session_missing: 'The WhatsApp link was not found. Please connect again.',
  stale: 'Linking was not completed. Please connect again.',
  recovery_failed: 'WhatsApp could not reconnect. Please connect again.',
}

export function describeConnectionReason(reason: string | null | undefined): string | null {
  if (!reason) return null
  return CONNECTION_REASONS[reason] ?? 'WhatsApp is not connected right now.'
}

/** Why a single message was not delivered, in plain words. */
const MESSAGE_ERRORS: Record<string, string> = {
  not_on_whatsapp: 'This number is not on WhatsApp',
  invalid_number: 'Invalid phone number',
  whatsapp_not_connected: 'WhatsApp was not connected',
  school_inactive: 'School plan expired or suspended',
  daily_cap_reached: 'Daily sending limit reached',
  session_logged_out: 'WhatsApp was disconnected before sending',
  gateway_unavailable: 'Messaging service was unavailable',
  empty_message: 'Message was empty',
}

export function describeMessageError(error: unknown): string | null {
  if (typeof error !== 'string' || !error) return null
  return MESSAGE_ERRORS[error] ?? error
}

/** Delivery status of a WhatsApp log row, as shown in Recent messages. */
export const LOG_STATUS_UI: Record<string, { label: string; variant: BadgeVariant }> = {
  PENDING_MSG: { label: 'Queued', variant: 'secondary' },
  SENT: { label: 'Sent ✓', variant: 'success' },
  DELIVERED: { label: 'Delivered ✓✓', variant: 'success' },
  READ: { label: 'Read ✓✓', variant: 'success' },
  FAILED: { label: 'Failed', variant: 'danger' },
}

/** "923001234567" → "+92 300 1234567" */
export function formatWhatsAppNumber(phone: string | null | undefined): string {
  if (!phone) return ''
  const match = /^92(\d{3})(\d{7})$/.exec(phone)
  return match ? `+92 ${match[1]} ${match[2]}` : `+${phone}`
}
