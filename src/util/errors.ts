export class BlockSmithError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BlockSmithError';
    this.code = code;
  }
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
  where?: [number, number, number];
  severity: 'error' | 'warning';
}

export class PlanValidationError extends BlockSmithError {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super(
      'PLAN_INVALID',
      `Build plan failed validation with ${issues.length} issue(s): ${issues
        .slice(0, 5)
        .map((issue) => issue.message)
        .join('; ')}`,
    );
    this.name = 'PlanValidationError';
    this.issues = issues;
  }
}

export class LLMError extends BlockSmithError {
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = 'LLMError';
  }
}

export class LLMStructuredError extends LLMError {
  readonly rawOutput: string;
  readonly validationErrors: string[];

  constructor(message: string, rawOutput: string, validationErrors: string[]) {
    super('LLM_STRUCTURED_OUTPUT', message);
    this.name = 'LLMStructuredError';
    this.rawOutput = rawOutput;
    this.validationErrors = validationErrors;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || (error as { code?: string }).code === 'ABORT_ERR')
  );
}
