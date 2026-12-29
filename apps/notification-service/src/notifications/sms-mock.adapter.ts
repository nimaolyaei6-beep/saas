import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AppEnvConfig,
  SmsMockSimulationMode,
} from '../config/env.validation.js';

export const MAX_SMS_MOCK_ATTEMPTS = 3;

export type FinalDeliveryStatus = 'SUCCESS' | 'FAILED';

export interface SimulatedDeliveryAttempt {
  attemptNumber: number;
  status: FinalDeliveryStatus;
  attemptedAt: Date;
  resultMessage: string;
}

export interface SimulatedSmsResult {
  finalStatus: FinalDeliveryStatus;
  attempts: SimulatedDeliveryAttempt[];
}

/**
 * Pure deterministic local simulation for SMS_MOCK delivery.
 * Makes zero external calls and uses zero randomness.
 * Maximum total attempts is strictly 3 (never 3 retries + 1 initial).
 */
export function runSmsMockSimulation(
  mode: SmsMockSimulationMode,
  baseTimestamp: Date = new Date(),
): SimulatedSmsResult {
  const baseMs = baseTimestamp.getTime();
  const attempts: SimulatedDeliveryAttempt[] = [];

  if (mode === 'SUCCESS') {
    attempts.push({
      attemptNumber: 1,
      status: 'SUCCESS',
      attemptedAt: new Date(baseMs),
      resultMessage: 'Mock SMS simulated successfully on attempt 1 of 3.',
    });
    return { finalStatus: 'SUCCESS', attempts };
  }

  if (mode === 'FAIL_FIRST_TWO_THEN_SUCCESS') {
    attempts.push(
      {
        attemptNumber: 1,
        status: 'FAILED',
        attemptedAt: new Date(baseMs),
        resultMessage:
          'Mock SMS simulated transient failure on attempt 1 of 3.',
      },
      {
        attemptNumber: 2,
        status: 'FAILED',
        attemptedAt: new Date(baseMs + 1),
        resultMessage:
          'Mock SMS simulated transient failure on attempt 2 of 3.',
      },
      {
        attemptNumber: 3,
        status: 'SUCCESS',
        attemptedAt: new Date(baseMs + 2),
        resultMessage: 'Mock SMS simulated successfully on attempt 3 of 3.',
      },
    );
    return { finalStatus: 'SUCCESS', attempts };
  }

  // FAIL_ALWAYS: strictly 3 failed attempts, final business outcome FAILED.
  for (let attemptNumber = 1; attemptNumber <= MAX_SMS_MOCK_ATTEMPTS; attemptNumber += 1) {
    attempts.push({
      attemptNumber,
      status: 'FAILED',
      attemptedAt: new Date(baseMs + (attemptNumber - 1)),
      resultMessage: `Mock SMS simulated failure on attempt ${attemptNumber} of ${MAX_SMS_MOCK_ATTEMPTS}.`,
    });
  }
  return { finalStatus: 'FAILED', attempts };
}

@Injectable()
export class SmsMockAdapter {
  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  getSimulationMode(): SmsMockSimulationMode {
    return this.configService.get('SMS_MOCK_SIMULATION_MODE', { infer: true });
  }

  deliver(baseTimestamp: Date = new Date()): SimulatedSmsResult {
    return runSmsMockSimulation(this.getSimulationMode(), baseTimestamp);
  }
}
