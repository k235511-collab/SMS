-- AlterEnum
ALTER TYPE "WhatsAppProviderMode" ADD VALUE 'QR_GATEWAY';

-- AlterTable
ALTER TABLE "whatsapp_campus_configs" ADD COLUMN     "gatewayConnectedAt" TIMESTAMP(3),
ADD COLUMN     "gatewayLastReason" TEXT,
ADD COLUMN     "gatewayPhoneNumber" TEXT,
ADD COLUMN     "gatewayPushName" TEXT,
ADD COLUMN     "gatewayStatus" TEXT;

-- CreateTable
CREATE TABLE "whatsapp_gateway_cursor" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "lastEventSeq" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_gateway_cursor_pkey" PRIMARY KEY ("id")
);

