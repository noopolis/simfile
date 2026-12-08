// Street frontage of a place: who stands in a declared window, and what share of
// visitors sit outside. The same rules apply whoever sent the person there.

const minuteOf = (clock: string): number => {
  const [h = 0, m = 0] = clock.split(":").map(Number);
  return h * 60 + m;
};

/** Whether `minute` falls in a span that may cross midnight. A span with equal ends stays open. */
export function frontageOpen(minute: number, from: string, to: string): boolean {
  const start = minuteOf(from), end = minuteOf(to), now = ((minute % 1440) + 1440) % 1440;
  if (start === end) return true;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export interface TerraceWeather {
  minute: number;
  from: string;
  to: string;
  /** 0 clear, 1 pouring. */
  rain: number;
  /** Degrees Celsius. */
  temperature: number;
  weekend: boolean;
}

/**
 * Share of a place's visitors who sit outside.
 * Closed hours and rain empty the terrace. Warm evenings and weekends fill it.
 */
export function terraceShare(weather: TerraceWeather): number {
  if (!frontageOpen(weather.minute, weather.from, weather.to)) return 0;
  if (weather.rain >= 0.35) return 0.04;
  const hour = ((weather.minute % 1440) + 1440) % 1440 / 60;
  const evening = hour >= 17 || hour < 1 ? 1 : hour >= 12 ? 0.45 : 0.2;
  const warm = weather.temperature >= 18 ? 1 : weather.temperature >= 12 ? 0.65 : 0.35;
  return Math.min(1, evening * warm * (weather.weekend ? 1.25 : 1));
}
