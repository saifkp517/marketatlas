import { Module } from '@nestjs/common';
import { WatchController } from './watch.controller';
import { WatchService } from './watch.service';

/** Watches: Bluesky early lane (Jetstream listener + engine) and the watch API for the setup agent. */
@Module({
  controllers: [WatchController],
  providers: [WatchService],
  exports: [WatchService],
})
export class WatchModule {}
