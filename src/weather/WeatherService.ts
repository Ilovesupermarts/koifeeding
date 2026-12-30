import { POND_CONFIG, WEATHER_OPTIONS } from '../config/pondConfig';
import type { LiveLocationWeather, WeatherCondition } from '../types/pond';

const CACHE_KEY = 'koi-pond:weather-cache-v1';

interface CachedWeatherRecord {
  readonly data: LiveLocationWeather;
}

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    weather_code?: number;
    cloud_cover?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    precipitation?: number;
    rain?: number;
    showers?: number;
  };
  daily?: {
    sunrise?: string[];
    sunset?: string[];
  };
}

interface BigDataCloudResponse {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  countryName?: string;
}

interface IpGeoResponse {
  city?: string;
  region?: string;
  latitude?: number;
  longitude?: number;
  success?: boolean;
}

/**
 * Resolves the user's real-time location name, local sunrise/sunset, and current live weather
 * using free zero-key APIs (Browser Geolocation + BigDataCloud reverse geocoding + Open-Meteo),
 * with automatic IP-geolocation and offline IANA-timezone fallbacks so the pond always works
 * cleanly on mobile, desktop, and offline PWA launches.
 */
export class WeatherService {
  private snapshot: LiveLocationWeather;
  private readonly listeners = new Set<(state: LiveLocationWeather) => void>();
  private refreshTimer = 0;
  private inFlight = false;
  private disposed = false;

  constructor() {
    const cached = this.loadCache();
    this.snapshot = cached ?? this.buildTimezoneFallback('locating');
  }

  public get current(): LiveLocationWeather {
    return this.snapshot;
  }

  public subscribe(listener: (state: LiveLocationWeather) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts initial geolocation + weather lookup and schedules periodic background refreshes. */
  public start(): void {
    if (this.disposed) return;

    const age = Date.now() - this.snapshot.updatedAt;
    if (this.snapshot.status !== 'live' || age > POND_CONFIG.weather.refreshIntervalMs) {
      void this.refresh(false);
    }

    window.clearInterval(this.refreshTimer);
    this.refreshTimer = window.setInterval(() => {
      if (!document.hidden) {
        void this.refresh(false);
      }
    }, POND_CONFIG.weather.refreshIntervalMs);
  }

  /**
   * Refreshes location and live weather. When `preferGps` is true (e.g. user tapped the location
   * badge or refresh button), explicitly retries browser GPS geolocation even if cached.
   */
  public async refresh(preferGps = true): Promise<LiveLocationWeather> {
    if (this.inFlight || this.disposed) return this.snapshot;
    this.inFlight = true;

    try {
      const coords = await this.resolveCoordinates(preferGps);
      if (this.disposed) return this.snapshot;

      if (!coords) {
        this.emit(this.buildTimezoneFallback('fallback'));
        return this.snapshot;
      }

      const [weatherResult, geoName] = await Promise.all([
        this.fetchOpenMeteo(coords.lat, coords.lon),
        coords.cityName
          ? Promise.resolve(coords.cityName)
          : this.reverseGeocode(coords.lat, coords.lon),
      ]);
      if (this.disposed) return this.snapshot;

      const locationName = geoName || coords.cityName || this.extractTimezoneCity();

      if (weatherResult) {
        const next: LiveLocationWeather = {
          locationName,
          source: coords.source,
          temperatureC: weatherResult.temperatureC,
          weather: weatherResult.weather,
          snowfall: weatherResult.snowfall,
          weatherLabel: weatherResult.weatherLabel,
          windSpeedKmh: weatherResult.windSpeedKmh,
          windDirectionDeg: weatherResult.windDirectionDeg,
          cloudCover: weatherResult.cloudCover,
          sunriseHour: weatherResult.sunriseHour,
          sunsetHour: weatherResult.sunsetHour,
          status: 'live',
          updatedAt: Date.now(),
        };
        this.saveCache(next);
        this.emit(next);
        return next;
      }

      const partial: LiveLocationWeather = {
        ...this.buildTimezoneFallback('fallback'),
        locationName,
        source: coords.source,
      };
      this.emit(partial);
      return partial;
    } catch {
      if (!this.disposed) {
        const fallback =
          this.snapshot.status === 'live'
            ? this.snapshot
            : this.buildTimezoneFallback('fallback');
        this.emit(fallback);
      }
      return this.snapshot;
    } finally {
      this.inFlight = false;
    }
  }

  public dispose(): void {
    this.disposed = true;
    window.clearInterval(this.refreshTimer);
    this.listeners.clear();
  }

  // =========================================================================
  // Location & Weather Resolution
  // =========================================================================

  private async resolveCoordinates(
    preferGps: boolean,
  ): Promise<{ lat: number; lon: number; cityName?: string; source: 'gps' | 'ip' } | null> {
    // 1. Try browser Geolocation API first (most accurate city + weather).
    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      const gps = await this.getBrowserPosition(preferGps ? 6500 : 4500);
      if (gps) {
        return { lat: gps.lat, lon: gps.lon, source: 'gps' };
      }
    }

    // 2. Fallback to lightweight CORS-enabled IP geolocation if GPS is unavailable or declined.
    const ipLoc = await this.fetchIpLocation();
    if (ipLoc) {
      return {
        lat: ipLoc.lat,
        lon: ipLoc.lon,
        cityName: ipLoc.cityName,
        source: 'ip',
      };
    }

    return null;
  }

  private getBrowserPosition(timeoutMs: number): Promise<{ lat: number; lon: number } | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val: { lat: number; lon: number } | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(guard);
        resolve(val);
      };

      const guard = window.setTimeout(() => done(null), timeoutMs + 300);

      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            done({
              lat: pos.coords.latitude,
              lon: pos.coords.longitude,
            });
          },
          () => done(null),
          {
            enableHighAccuracy: false,
            timeout: timeoutMs,
            maximumAge: 10 * 60 * 1000,
          },
        );
      } catch {
        done(null);
      }
    });
  }

  private async fetchIpLocation(): Promise<{
    lat: number;
    lon: number;
    cityName?: string;
  } | null> {
    // 1. GeoJS (CORS-friendly, generous rate limits, no API key).
    const geojs = await this.fetchJson<{
      city?: string;
      region?: string;
      latitude?: string | number;
      longitude?: string | number;
    }>('https://get.geojs.io/v1/ip/geo.json');
    if (geojs) {
      const lat = Number(geojs.latitude);
      const lon = Number(geojs.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return {
          lat,
          lon,
          cityName: geojs.city || geojs.region || undefined,
        };
      }
    }

    // 2. Secondary fallback: ipwho.is.
    const data = await this.fetchJson<IpGeoResponse>('https://ipwho.is/');
    if (
      data &&
      data.success !== false &&
      typeof data.latitude === 'number' &&
      typeof data.longitude === 'number'
    ) {
      return {
        lat: data.latitude,
        lon: data.longitude,
        cityName: data.city || data.region || undefined,
      };
    }
    return null;
  }

  private async reverseGeocode(lat: number, lon: number): Promise<string | null> {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat.toFixed(4))}&longitude=${encodeURIComponent(lon.toFixed(4))}&localityLanguage=en`;
    const data = await this.fetchJson<BigDataCloudResponse>(url);
    if (!data) return null;
    const candidate = data.city || data.locality || data.principalSubdivision || data.countryName;
    return candidate ? candidate.trim() : null;
  }

  private async fetchOpenMeteo(
    lat: number,
    lon: number,
  ): Promise<{
    temperatureC: number | null;
    weather: WeatherCondition;
    snowfall?: WeatherCondition;
    weatherLabel: string;
    windSpeedKmh: number;
    windDirectionDeg: number;
    cloudCover: number;
    sunriseHour: number;
    sunsetHour: number;
  } | null> {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,precipitation,rain,showers` +
      `&daily=sunrise,sunset&timezone=auto&forecast_days=1`;

    const data = await this.fetchJson<OpenMeteoResponse>(url);
    if (!data?.current) return null;

    const cur = data.current;
    const code = typeof cur.weather_code === 'number' ? cur.weather_code : 0;
    const windSpeedKmh = typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : 6;
    const windDirectionDeg = typeof cur.wind_direction_10m === 'number' ? cur.wind_direction_10m : 220;
    const cloudCover =
      typeof cur.cloud_cover === 'number' ? Math.max(0, Math.min(1, cur.cloud_cover / 100)) : 0.25;
    const precipMm = Math.max(cur.precipitation ?? 0, cur.rain ?? 0, cur.showers ?? 0);

    const weather = mapWmoToWeatherCondition(code, windSpeedKmh, precipMm, cloudCover);
    const meta = WEATHER_OPTIONS.find((w) => w.id === weather);

    const sunriseHour = parseIsoLocalHour(data.daily?.sunrise?.[0], 6.25);
    const sunsetHour = parseIsoLocalHour(data.daily?.sunset?.[0], 18.75);

    return {
      temperatureC:
        typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m) : null,
      weather,
      snowfall: snowfallOf(code),
      weatherLabel: meta?.label ?? 'Clear',
      windSpeedKmh,
      windDirectionDeg,
      cloudCover,
      sunriseHour,
      sunsetHour,
    };
  }

  private async fetchJson<T>(url: string): Promise<T | null> {
    if (typeof fetch !== 'function') return null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), POND_CONFIG.weather.fetchTimeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private buildTimezoneFallback(status: 'locating' | 'fallback'): LiveLocationWeather {
    return {
      locationName: this.extractTimezoneCity(),
      source: 'timezone',
      temperatureC: null,
      weather: 'partlyCloudy',
      weatherLabel: 'Partly Cloudy',
      windSpeedKmh: 7,
      windDirectionDeg: 225,
      cloudCover: 0.28,
      sunriseHour: 6.25,
      sunsetHour: 18.75,
      status,
      updatedAt: Date.now(),
    };
  }

  private extractTimezoneCity(): string {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz && tz.includes('/')) {
        const parts = tz.split('/');
        const raw = parts[parts.length - 1];
        const cleaned = raw.replace(/_/g, ' ').trim();
        if (cleaned.length > 0 && cleaned.toLowerCase() !== 'utc') {
          return cleaned;
        }
      }
    } catch {
      // Ignore unavailable Intl API.
    }
    return 'Garden Pond';
  }

  private loadCache(): LiveLocationWeather | null {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedWeatherRecord;
      if (!parsed?.data || typeof parsed.data.updatedAt !== 'number') return null;
      // Keep cached city & weather up to 45 minutes across quick reloads while refreshing in background.
      if (Date.now() - parsed.data.updatedAt > 45 * 60 * 1000) return null;
      return parsed.data;
    } catch {
      return null;
    }
  }

  private saveCache(data: LiveLocationWeather): void {
    try {
      const record: CachedWeatherRecord = { data };
      localStorage.setItem(CACHE_KEY, JSON.stringify(record));
    } catch {
      // Ignore private-mode storage errors.
    }
  }

  private emit(next: LiveLocationWeather): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}

/**
 * Snow as weather of the winter garden, where the wet kinds of weather are flurries, snow and heavy
 * snow (WMO codes 71..77, 85, 86); `undefined` when none is falling.
 */
function snowfallOf(wmoCode: number): WeatherCondition | undefined {
  if (wmoCode === 71 || wmoCode === 77 || wmoCode === 85) return 'drizzle';
  if (wmoCode === 73) return 'rain';
  if (wmoCode === 75 || wmoCode === 86) return 'heavyRain';
  return undefined;
}

/**
 * Maps WMO Weather Interpretation Codes (0..99) + wind/precipitation into our 9 pond weather
 * conditions. In autumn and in the cherry season it never snows: there the snow codes (71..77,
 * 85..86) are gracefully mapped to mist or gentle cold drizzle (in winter see `snowfallOf()`).
 */
export function mapWmoToWeatherCondition(
  wmoCode: number,
  windSpeedKmh: number,
  precipMm: number,
  cloudCover: number,
): WeatherCondition {
  // Thunderstorms (95, 96, 99)
  if (wmoCode >= 95) return 'thunderstorm';

  // Heavy rain / violent showers (65, 82) or intense precipitation rate
  if (wmoCode === 65 || wmoCode === 82 || precipMm >= 5.0) return 'heavyRain';

  // Moderate / slight rain & showers (61, 63, 66, 67, 80, 81)
  if (
    wmoCode === 61 ||
    wmoCode === 63 ||
    wmoCode === 66 ||
    wmoCode === 67 ||
    wmoCode === 80 ||
    wmoCode === 81 ||
    precipMm >= 1.0
  ) {
    return 'rain';
  }

  // Drizzle (51, 53, 55, 56, 57) or trace rain
  if ((wmoCode >= 51 && wmoCode <= 57) || precipMm > 0.05) {
    return 'drizzle';
  }

  // Fog & rime mist (45, 48)
  if (wmoCode === 45 || wmoCode === 48) return 'mist';

  // Snow codes outside the winter garden -> map softly to serene mist.
  if ((wmoCode >= 71 && wmoCode <= 77) || wmoCode === 85 || wmoCode === 86) {
    return 'mist';
  }

  // Dry but noticeably breezy conditions highlight surface wind chop and drifting leaves.
  if (windSpeedKmh >= 22) return 'windy';

  // Cloudiness tiers (0..3)
  if (wmoCode === 3 || cloudCover >= 0.8) return 'overcast';
  if (wmoCode === 2 || cloudCover >= 0.35) return 'partlyCloudy';
  return 'clear';
}

function parseIsoLocalHour(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const match = /T(\d{2}):(\d{2})/.exec(iso);
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return fallback;
  return hours + minutes / 60;
}

/** Returns current device local time as decimal hours in [0, 24). */
export function getLocalDecimalHours(date = new Date()): number {
  return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
}

/** Formats decimal hours (0..24) as 24-hour HH:MM (e.g. "07:15", "19:45"). */
export function formatDecimalHours(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const totalMinutes = Math.round(wrapped * 60) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
