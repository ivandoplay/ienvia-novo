// ============================================================================
// Motor Ienvia - Exportações Públicas
// ============================================================================

// Tipos
export * from './types.js';

// Journal Adapter
export {
  MotorJournal,
  createMotorJournal,
  MotorJournalOptions,
  MotorMetrics,
  IdempotencyError,
  EventPayloadMap,
} from './journal-adapter.js';

// Motor Principal
export {
  Motor,
  createMotor,
  MotorOptions,
  MotorState,
} from './motor.js';