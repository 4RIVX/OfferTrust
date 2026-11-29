export type FormFieldErrors = Record<string, string | undefined>;

export function getFormFieldErrors(
  issues: readonly { path: readonly unknown[]; message: string }[],
): FormFieldErrors {
  return issues.reduce<FormFieldErrors>((errors, issue) => {
    const field = issue.path[0];
    if (typeof field === 'string' && !errors[field]) errors[field] = issue.message;
    return errors;
  }, {});
}
