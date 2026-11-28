import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { RecoveryAdminGuard } from '../recovery/recovery-admin.guard';
/** Operational bearer identity and administrative approval are independent credentials. */
@Injectable()
export class CashSupervisorGuard implements CanActivate {
  constructor(private readonly admin: RecoveryAdminGuard) {}
  canActivate(context: ExecutionContext): Promise<boolean> {
    const value=context.switchToHttp().getRequest().headers['x-pos-admin-authorization'];
    return this.admin.authorize(typeof value==='string'?value:undefined);
  }
}
