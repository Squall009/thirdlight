/**
 * The code of a type error, as a check reports it (its `reason` is the
 * TypeScript error number, `ts2353`). Every other code a check reports stops
 * a publish as well; a type error does not.
 */
export const TYPE_ERROR_CODE = 'behavior_type_error' as const;
