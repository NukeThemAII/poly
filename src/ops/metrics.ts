export type MetricLabels = Record<string, string | number | boolean>;

export interface MetricPoint {
  name: string;
  labels: MetricLabels;
  value: number;
}

export interface HistogramPoint {
  name: string;
  labels: MetricLabels;
  count: number;
  sum: number;
  min: number;
  max: number;
}

export interface MetricsSnapshot {
  counters: MetricPoint[];
  gauges: MetricPoint[];
  histograms: HistogramPoint[];
}

export class MetricsRegistry {
  private counters = new Map<string, MetricPoint>();
  private gauges = new Map<string, MetricPoint>();
  private histograms = new Map<string, HistogramPoint>();

  incrementCounter(name: string, labels: MetricLabels = {}, value = 1): void {
    const key = buildKey(name, labels);
    const existing = this.counters.get(key);
    if (existing) {
      existing.value += value;
      return;
    }
    this.counters.set(key, { name, labels, value });
  }

  setGauge(name: string, value: number, labels: MetricLabels = {}): void {
    const key = buildKey(name, labels);
    this.gauges.set(key, { name, labels, value });
  }

  observeHistogram(name: string, value: number, labels: MetricLabels = {}): void {
    const key = buildKey(name, labels);
    const existing = this.histograms.get(key);
    if (!existing) {
      this.histograms.set(key, {
        name,
        labels,
        count: 1,
        sum: value,
        min: value,
        max: value,
      });
      return;
    }
    existing.count += 1;
    existing.sum += value;
    existing.min = Math.min(existing.min, value);
    existing.max = Math.max(existing.max, value);
  }

  snapshot(): MetricsSnapshot {
    return {
      counters: Array.from(this.counters.values()),
      gauges: Array.from(this.gauges.values()),
      histograms: Array.from(this.histograms.values()),
    };
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
  }
}

export const metrics = new MetricsRegistry();

function buildKey(name: string, labels: MetricLabels): string {
  const labelKeys = Object.keys(labels).sort();
  if (labelKeys.length === 0) {
    return name;
  }
  const serialized = labelKeys
    .map((key) => `${key}=${String(labels[key])}`)
    .join(",");
  return `${name}|${serialized}`;
}
