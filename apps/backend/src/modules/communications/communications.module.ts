import { Module } from '@nestjs/common'
import { CommunicationsController } from './communications.controller'
import { SmsService } from './sms.service'
import { EmailService } from './email.service'
import { WhatsappService } from './whatsapp.service'
import { WhatsAppGatewayClient } from './whatsapp-gateway.client'
import { WhatsAppGatewayEventsService } from './whatsapp-gateway-events.service'
import { WhatsAppGatewayWebhookController } from './whatsapp-gateway-webhook.controller'

@Module({
    controllers: [CommunicationsController, WhatsAppGatewayWebhookController],
    providers: [SmsService, EmailService, WhatsappService, WhatsAppGatewayClient, WhatsAppGatewayEventsService],
    exports: [SmsService, EmailService, WhatsappService],
})
export class CommunicationsModule { }
