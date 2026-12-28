import { Module } from '@nestjs/common';
import { LocalAccessController } from './local-access.js';
import { AuthenticationGuard } from './authentication.guard.js';
import { AuthTokenVerifier } from './auth-token.verifier.js';

@Module({
  controllers: [LocalAccessController],
  providers: [AuthTokenVerifier, AuthenticationGuard],
  exports: [AuthTokenVerifier, AuthenticationGuard],
})
export class AuthModule {}
