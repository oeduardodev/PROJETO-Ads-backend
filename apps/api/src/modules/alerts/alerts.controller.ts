import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Ip,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiRateLimitService } from '../../common/security/api-rate-limit.js';
import { email, emailReady, site, subscriptionSchema, vapid } from './channels.js';

const institutions = z
  .array(z.uuid())
  .min(1)
  .max(500)
  .refine((ids) => new Set(ids).size === ids.length);
const eligible = { publicFlag: true, sources: { some: {} } };
const pushRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), subscription: subscriptionSchema, institutions }),
  z.object({ action: z.literal('read'), subscription: subscriptionSchema }),
  z.object({ action: z.literal('cancel'), subscription: subscriptionSchema }),
]);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const expires = () => new Date(Date.now() - 86400000);

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException();
  return result.data;
}

async function save(
  tx: Prisma.TransactionClient,
  address: string,
  ids: string[],
  keys?: { auth: string; p256dh: string },
) {
  const sub = await tx.alertSubscription.upsert({
    where: { address },
    update: { address },
    create: { address, channel: keys ? 'push' : 'email', credentials: keys },
  });
  if (keys) checkKeys(sub.credentials, keys);
  await tx.alertInterest.deleteMany({
    where: { subscriptionId: sub.id, institutionId: { notIn: ids } },
  });
  // Unchanged choices retain their original opt-in time.
  await tx.alertInterest.createMany({
    data: ids.map((institutionId) => ({ subscriptionId: sub.id, institutionId })),
    skipDuplicates: true,
  });
}
function checkKeys(stored: unknown, keys: { auth: string; p256dh: string }) {
  const current = stored as typeof keys | null;
  if (current?.auth !== keys.auth || current.p256dh !== keys.p256dh)
    throw new BadRequestException();
}

@Controller('alerts')
export class AlertsController {
  constructor(
    private readonly db: PrismaService,
    private readonly limiter: ApiRateLimitService,
  ) {}

  private async limit(ip: string, max = 30) {
    const result = await this.limiter.consume('alert-write', ip, max);
    if (!result.allowed) throw new HttpException('Too many requests', 429);
  }

  private async choices(ids: string[]) {
    const choices = await this.db.institution.findMany({
      where: { ...eligible, id: { in: ids } },
      select: { acronym: true },
    });
    if (choices.length !== ids.length) throw new BadRequestException();
    return choices
      .map((i) => i.acronym)
      .sort()
      .join(', ');
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async options() {
    const rows = await this.db.institution.findMany({
      where: eligible,
      select: { id: true, name: true, acronym: true },
      orderBy: { acronym: 'asc' },
    });
    return { institutions: rows, pushKey: vapid()?.publicKey ?? null, email: emailReady() };
  }

  @Post('push')
  @HttpCode(200)
  async push(@Body() body: unknown, @Ip() ip: string) {
    await this.limit(ip);
    const data = parse(pushRequest, body);
    const { endpoint: address, keys } = data.subscription;
    if (data.action === 'save') {
      if (!vapid()) throw new ServiceUnavailableException();
      await this.choices(data.institutions);
      await this.db.$transaction((tx) => save(tx, address, data.institutions, keys));
      return { institutions: data.institutions };
    }
    const sub = await this.db.alertSubscription.findUnique({
      where: { address },
      include: { interests: true },
    });
    if (!sub) return { institutions: [] };
    checkKeys(sub.credentials, keys);
    if (data.action === 'cancel') {
      await this.db.alertSubscription.deleteMany({ where: { id: sub.id } });
      return { institutions: [] };
    }
    return { institutions: sub.interests.map((i) => i.institutionId) };
  }

  @Post('email')
  @HttpCode(202)
  async requestEmail(@Body() body: unknown, @Ip() ip: string) {
    if (!emailReady()) throw new ServiceUnavailableException();
    await this.limit('email:' + ip, 5);
    const data = parse(z.object({ email: z.email().max(254), institutions }), body);
    const address = data.email.toLowerCase();
    await this.limit('address:' + address, 1);
    const names = await this.choices(data.institutions);
    const token = randomBytes(32).toString('base64url');
    const hash = digest(token);
    const changed = await this.db.$executeRaw`
      INSERT INTO alert_confirmations(email,digest,institutions)
      VALUES (${address},${hash},${data.institutions}::uuid[])
      ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,institutions=excluded.institutions,created_at=now()
      WHERE alert_confirmations.created_at < now()-interval '10 minutes'`;
    if (changed) {
      try {
        await email(
          address,
          'Confirme seus alertas do Além do SiSU',
          'Receba novos editais de ' +
            names +
            '. Esta seleção substituirá a anterior.\n\nConfirme em até 24 horas em ' +
            site +
            '/alertas#confirmar=' +
            token +
            '\n\nSe não pediu a alteração, ignore esta mensagem.',
          hash,
        );
      } catch {
        await this.db.alertConfirmation.deleteMany({ where: { digest: hash } });
        throw new ServiceUnavailableException();
      }
    }
    return { pending: true };
  }

  @Post('confirm')
  @HttpCode(200)
  async confirm(@Body() body: unknown, @Ip() ip: string) {
    await this.limit(ip);
    const { token } = parse(z.object({ token: z.string().regex(/^[\w-]{43}$/u) }), body);
    return this.db.$transaction(async (tx) => {
      const where = { digest: digest(token), createdAt: { gt: expires() } };
      const pending = await tx.alertConfirmation.findFirst({ where });
      if (!pending || !(await tx.alertConfirmation.deleteMany({ where })).count)
        throw new BadRequestException();
      await save(tx, pending.email, pending.institutions);
      return { confirmed: true };
    });
  }

  @Post('unsubscribe')
  @HttpCode(200)
  async unsubscribe(@Body() body: unknown, @Ip() ip: string) {
    await this.limit(ip);
    const { token } = parse(z.object({ token: z.uuid() }), body);
    await this.db.$transaction(async (tx) => {
      const sub = await tx.alertSubscription.findFirst({
        where: { channel: 'email', cancelToken: token },
      });
      if (sub) {
        await tx.alertConfirmation.deleteMany({ where: { email: sub.address } });
        await tx.alertSubscription.deleteMany({ where: { id: sub.id } });
      }
    });
    return { cancelled: true };
  }
}
