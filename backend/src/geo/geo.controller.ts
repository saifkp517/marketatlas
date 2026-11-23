import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { fetchCoverage, type Coverage } from './coverage';

// Map helpers for the setup editor. Overpass is called from here, not the browser:
// it rejects some browser requests, and the server can cache answers.
@ApiTags('geo')
@Controller('api/geo')
export class GeoController {
  private cache = new Map<string, Coverage>();

  /** Countries (ISO codes) a circle touches and the biggest places inside it. */
  @Get('coverage')
  async coverage(
    @Req() req: Request,
    @Query('lat') latQ: string,
    @Query('lon') lonQ: string,
    @Query('radiusKm') rQ: string,
  ) {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session)
      throw new UnauthorizedException({ message: 'Sign in first.' });
    const [lat, lon, r] = [Number(latQ), Number(lonQ), Number(rQ)];
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && r >= 1 && r <= 2000))
      throw new BadRequestException({ message: 'Bad lat, lon or radiusKm.' });
    const key = `${lat.toFixed(2)},${lon.toFixed(2)},${Math.round(r)}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      const out = await fetchCoverage(lat, lon, r);
      if (this.cache.size > 2000) this.cache.clear();
      this.cache.set(key, out);
      return out;
    } catch (e) {
      throw new BadGatewayException({
        message: `Map lookup failed: ${(e as Error).message}`,
      });
    }
  }
}
