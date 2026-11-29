import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common'
import { ApiExcludeController } from '@nestjs/swagger'
import type { Request } from 'express'
import { Public } from '../../common/decorators/public.decorator'
import type { GatewayEvent } from './whatsapp-gateway.client'
import { verifyGatewaySignature, WhatsAppGatewayEventsService } from './whatsapp-gateway-events.service'

/**
 * Receives signed events from the WhatsApp gateway (session status, delivery receipts).
 * Public (no JWT), authenticated by HMAC signature instead. No tenant guard: the
 * events service scopes every update itself.
 */
@ApiExcludeController()
@Controller('webhooks/whatsapp-gateway')
export class WhatsAppGatewayWebhookController {
  private readonly logger = new Logger(WhatsAppGatewayWebhookController.name)

  constructor(private readonly events: WhatsAppGatewayEventsService) {}

  @Public()
  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-signature') signature: string | undefined,
    @Body() body: GatewayEvent,
  ) {
    const secret = (process.env.WHATSAPP_GATEWAY_WEBHOOK_SECRET || '').trim()
    if (!request.rawBody || !verifyGatewaySignature(secret, request.rawBody, signature)) {
      this.logger.warn('Rejected WhatsApp gateway webhook with a missing or invalid signature')
      throw new UnauthorizedException('Invalid signature')
    }

    await this.events.handleEvent(body)
    await this.events.advanceCursor(body.seq)
    return { ok: true }
  }
}
