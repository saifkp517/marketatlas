import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { pool } from '../db/client';
import { weeklyForAll } from './build';

/** Writes a weekly report for each project once a day (same setTimeout pattern as the nightly job). */
const HOUR_UTC = 6;

@Injectable()
export class ReportsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ReportsService.name);
  private timer?: NodeJS.Timeout;

  onModuleInit() {
    if (process.env.NODE_ENV !== 'test') this.schedule();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  private schedule() {
    const next = new Date();
    next.setUTCHours(HOUR_UTC, 0, 0, 0);
    if (next.getTime() <= Date.now()) next.setUTCDate(next.getUTCDate() + 1);
    this.timer = setTimeout(() => {
      void weeklyForAll(pool, (m) => this.log.log(m)).finally(() => this.schedule());
    }, next.getTime() - Date.now());
  }
}
