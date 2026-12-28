import { Global, Module } from '@nestjs/common';
import { IdentityClientService } from './identity-client.service.js';

@Global()
@Module({
  providers: [IdentityClientService],
  exports: [IdentityClientService],
})
export class IdentityClientModule {}
