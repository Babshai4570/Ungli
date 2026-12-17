import React from 'react';
import { AlertTriangle, CloudRain, MapPinOff, RefreshCw, Sun, Wind } from 'lucide-react';
import type { RestrictedZone, WeatherCity } from '../types/ops';

interface TopLiveStripProps {
  weather: WeatherCity[];
  weatherLoading: boolean;
  weatherError: string | null;
  onRefreshWeather: () => void;
  restrictedZones: RestrictedZone[];
  onOpenRestricted: () => void;
}

export const TopLiveStrip: React.FC<TopLiveStripProps> = ({
  weather,
  weatherLoading,
  weatherError,
  onRefreshWeather,
  restrictedZones,
  onOpenRestricted,
}) => {
  const activeZones = restrictedZones.filter((z) => z.status === 'Active');
  const severeCities = weather.filter((w) => w.alertLevel === 'severe');

  return (
    <div className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 lg:px-6">
        {/* Live Bangladesh Weather */}
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto py-0.5">
          <div className="flex shrink-0 items-center gap-1.5 text-[14.5px] font-extrabold text-[var(--text-sub)]">
            <Sun className="h-4 w-4 text-amber-500 dark:text-amber-400" />
            <span>Live Weather</span>
            <button
              type="button"
              onClick={onRefreshWeather}
              disabled={weatherLoading}
              title="Refresh live weather"
              className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-main)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${weatherLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {weatherError && weather.length === 0 ? (
            <span className="text-[14.5px] font-bold text-[var(--text-muted)]">Weather feed unavailable</span>
          ) : (
            <div className="flex items-center gap-3 text-[14.5px]">
              {weather.map((w, idx) => (
                <React.Fragment key={w.city}>
                  {idx > 0 && <span className="text-[var(--border-main)] font-extrabold" aria-hidden="true">·</span>}
                  <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                    <span className="font-bold text-[var(--text-sub)]">{w.city}</span>
                    <span className="font-mono tabular-nums font-extrabold text-[var(--text-main)]">
                      {w.tempC !== null ? `${w.tempC}°C` : '—'}
                    </span>
                    {w.alertLevel === 'severe' && w.alertBadge && (
                      <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-extrabold text-red-700 dark:text-red-300 border border-red-500/35">
                        {w.alertBadge.includes('Cyclone') ? (
                          <Wind className="h-3 w-3" />
                        ) : w.alertBadge.includes('Flood') ? (
                          <CloudRain className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {w.alertBadge}
                      </span>
                    )}
                    {w.alertLevel === 'watch' && w.alertBadge && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300 border border-amber-500/35">
                        {w.alertBadge}
                      </span>
                    )}
                  </div>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        {/* Restricted Places & Weather Advisory Summary */}
        <div className="flex shrink-0 items-center gap-3">
          {severeCities.length > 0 && (
            <span className="hidden xl:inline-flex items-center gap-1.5 text-sm font-extrabold text-red-700 dark:text-red-300">
              <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400" />
              {severeCities.length} district weather warning{severeCities.length > 1 ? 's' : ''}
            </span>
          )}

          <button
            type="button"
            onClick={onOpenRestricted}
            className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-1.5 text-sm font-extrabold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 ${
              activeZones.length > 0
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25'
                : 'border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-main)] hover:opacity-85'
            }`}
          >
            <MapPinOff className={`h-4 w-4 ${activeZones.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--text-muted)]'}`} />
            <span>Restricted Zones:</span>
            <span className="font-mono tabular-nums font-extrabold">{activeZones.length}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
