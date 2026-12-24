// Firestore's codes for a write that lost a race: not found, already exists,
// failed precondition and aborted. Anything else may have been saved.
export const isConflict = (error: unknown) =>
  [5, 6, 9, 10].includes((error as { code?: number }).code ?? 0)
