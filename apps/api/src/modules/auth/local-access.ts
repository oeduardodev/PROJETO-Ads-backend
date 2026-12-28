import { Body, Controller, Headers, Post, UnauthorizedException, Header } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthPrincipal } from './auth-token.verifier.js';

const issuer = 'urn:alem-do-sisu:local-admin';
function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
export async function issueCode(db: PrismaService, subject: string) {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(subject)) throw new Error('Invalid admin name');
  const code = randomBytes(32).toString('base64url');
  await db.$transaction(async (tx) => {
    const admin = await tx.adminUser.upsert({
      where: { issuer_subject: { issuer, subject } },
      update: {},
      create: { issuer, subject, role: 'ADMIN' },
    });
    if (!admin.active) throw new Error('Admin is inactive');
    await tx.adminAccess.deleteMany({
      where: { OR: [{ expiresAt: { lt: new Date() } }, { adminId: admin.id, kind: 'code' }] },
    });
    await tx.adminAccess.create({
      data: {
        adminId: admin.id,
        digest: digest(code),
        kind: 'code',
        expiresAt: new Date(Date.now() + 300000),
      },
    });
  });
  return code;
}

export async function sessionIdentity(db: PrismaService, token: string): Promise<AuthPrincipal> {
  const row = await db.adminAccess.findFirst({
    where: { digest: digest(token), kind: 'session', expiresAt: { gt: new Date() } },
  });
  if (!row) throw new UnauthorizedException();
  const admin = await db.adminUser.findFirst({ where: { id: row.adminId, active: true, issuer } });
  if (!admin) throw new UnauthorizedException();
  return { issuer, subject: admin.subject, audience: 'admin', claims: {} };
}

@Controller('admin/access')
export class LocalAccessController {
  constructor(private readonly db: PrismaService) {}
  @Post('exchange')
  @Header('Cache-Control', 'no-store')
  async exchange(@Body('code') code: unknown) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code))
      throw new UnauthorizedException();
    const token = 'ads_' + randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 1800000);
    await this.db.$transaction(async (tx) => {
      const row = await tx.adminAccess.findFirst({
        where: { digest: digest(code), kind: 'code', expiresAt: { gt: new Date() } },
      });
      if (!row) throw new UnauthorizedException();
      const used = await tx.adminAccess.deleteMany({
        where: { digest: row.digest, kind: 'code', expiresAt: { gt: new Date() } },
      });
      if (!used.count) throw new UnauthorizedException();
      const admin = await tx.adminUser.findFirst({
        where: { id: row.adminId, issuer, active: true },
      });
      if (!admin) throw new UnauthorizedException();
      await tx.adminAccess.create({
        data: { adminId: admin.id, digest: digest(token), kind: 'session', expiresAt },
      });
      await tx.auditEvent.create({
        data: {
          actorAdminUserId: admin.id,
          actorIssuer: issuer,
          actorSubject: admin.subject,
          action: 'admin.login',
          resourceType: 'admin',
          resourceId: admin.id,
          reason: 'One-time code redeemed',
        },
      });
    });
    return { token, expiresAt };
  }

  @Post('logout')
  async logout(@Headers('authorization') header?: string) {
    if (header?.startsWith('Bearer ads_'))
      await this.db.adminAccess.deleteMany({
        where: { kind: 'session', digest: digest(header.slice(7)) },
      });
    return { ok: true };
  }
}
