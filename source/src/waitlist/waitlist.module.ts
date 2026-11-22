import { Module } from '@nestjs/common';
import { WaitlistController } from './waitlist.controller';
import { WelcomeSweeper } from './welcome';

@Module({ controllers: [WaitlistController], providers: [WelcomeSweeper] })
export class WaitlistModule {}
