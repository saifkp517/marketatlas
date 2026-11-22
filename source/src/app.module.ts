import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ClassifyModule } from './classify/classify.module';
import { InvitesModule } from './invites/invites.module';
import { RealtimeModule } from './realtime/realtime.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Module({
  imports: [ClassifyModule, InvitesModule, WorkspacesModule, RealtimeModule, WaitlistModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
