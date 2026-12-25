import { ValidateIf } from 'class-validator';

/**
 * Optional validator for non-nullable PATCH/create fields.
 * Unlike @IsOptional() (which skips both undefined and null), this skips only
 * undefined so omitted properties remain optional while explicit null fails
 * validation with HTTP 400.
 */
export function IsOptionalNotNull(): PropertyDecorator {
  return ValidateIf((_object: unknown, value: unknown) => value !== undefined);
}
