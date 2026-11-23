import { Injectable } from '@nestjs/common';
import { resolve } from 'node:path';
import { classifyLine, loadRules } from './classify';
import type { EventRow, Rules } from './classify';

/** Config dir: SOURCE_CONFIG_DIR, else ./config. */
export const CONFIG_DIR = resolve(
  process.env.SOURCE_CONFIG_DIR ?? resolve(__dirname, '../../config'),
);

@Injectable()
export class ClassifyService {
  readonly rules: Rules = loadRules(CONFIG_DIR);

  classifyLine(line: string): EventRow[] {
    return classifyLine(line, this.rules);
  }
}
