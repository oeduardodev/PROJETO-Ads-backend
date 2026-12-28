import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { PrismaService } from '../../database/prisma.service.js';
import { sessionIdentity } from './local-access.js';
import { AuthTokenVerifier, type AuthPrincipal } from './auth-token.verifier.js';

interface AuthenticatedRequest {
  headers: IncomingHttpHeaders;
  auth?: AuthPrincipal;
}

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly tokens: AuthTokenVerifier,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization;
    request.auth =
      header && /^Bearer ads_[A-Za-z0-9_-]{43}$/.test(header)
        ? await sessionIdentity(this.db, header.slice(7))
        : await this.tokens.verifyAuthorizationHeader(header);
    return true;
  }
}
