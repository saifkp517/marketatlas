import { Module } from '@nestjs/common';
import { BurstsService } from './bursts/bursts.service';
import { FetchService } from './fetch/fetch.service';
import { StoriesService } from './stories/stories.service';
import { IncidentsService } from './storylines/incidents.service';

/** The core data flow: fetch GDELT -> classify per project -> store -> embed + attach to stories -> burst detection + alerts. */
@Module({
  providers: [FetchService, StoriesService, BurstsService, IncidentsService],
  exports: [FetchService, StoriesService, BurstsService, IncidentsService],
})
export class PipelineModule {}
