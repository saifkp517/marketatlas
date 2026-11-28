import { Module } from '@nestjs/common';
import { BurstsService } from './bursts/bursts.service';
import { FetchService } from './fetch/fetch.service';
import { StoriesService } from './stories/stories.service';

/** The core data flow: fetch GDELT -> classify per project -> store -> embed + attach to stories -> burst detection + alerts. */
@Module({
  providers: [FetchService, StoriesService, BurstsService],
  exports: [FetchService, StoriesService, BurstsService],
})
export class PipelineModule {}
