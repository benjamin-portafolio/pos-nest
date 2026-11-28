import { CashSupervisorGuard } from './cash-supervisor.guard';
import { RecoveryAdminGuard } from '../recovery/recovery-admin.guard';
import { ExecutionContext } from '@nestjs/common';
describe('CashSupervisorGuard',()=>{
  test('verifies administrator header without replacing the enrolled device bearer',async()=>{
    const authorize=jest.fn().mockResolvedValue(true);
    const headers={authorization:'Bearer device-token','x-pos-admin-authorization':'Basic admin-proof'};
    const guard=new CashSupervisorGuard({authorize} as unknown as RecoveryAdminGuard);
    const context={switchToHttp:()=>({getRequest:()=>({headers})})} as unknown as ExecutionContext;
    expect(await guard.canActivate(context)).toBe(true);expect(authorize).toHaveBeenCalledWith('Basic admin-proof');expect(headers.authorization).toBe('Bearer device-token');
  });
});
