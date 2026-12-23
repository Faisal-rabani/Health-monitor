export const capabilityStates = ['confirmed','experimental','unverified','unsupported','unavailable'] as const;
export type Capability = typeof capabilityStates[number];
export type Metric =
  | { source: 'measured' | 'demo'; value: number }
  | { source: 'derived' | 'estimate'; value: number; algorithm: string }
  | { source: 'unavailable'; reason: string };

export interface HeartRate {
  bpm: number;
  contact: 'unknown' | 'detected' | 'absent';
  rrMs: number[];
  energyKj?: number;
}
export interface HeartRateEvent extends HeartRate {
  id: string;
  deviceId: string;
  recordedAt: string;
  source: 'measured';
}
